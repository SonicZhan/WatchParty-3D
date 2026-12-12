"""Expose the room TLS and ACME HTTP-01 on the game's public TCP port."""

import asyncio
import contextlib
import os
import re
import signal
import ssl
from pathlib import Path


HOST = os.environ.get("INGRESS_HOST", "YOUR_SERVER_IP")
DATA = Path.home() / ".local/share/guansai-ingress"
CERT = DATA / "acme" / "certificates" / f"{HOST}.crt"
KEY = CERT.with_suffix(".key")
TOKEN_PATH = re.compile(rb"/\.well-known/acme-challenge/([A-Za-z0-9_-]{1,128})")
BACKEND_PORT = 41732
# Allow 50 spectators a WebSocket, concurrent HTTP connections and a reconnect.
MAX_CONNECTIONS = int(os.environ.get("INGRESS_MAX_CONNECTIONS", 50 * 8))
if MAX_CONNECTIONS < 1:
    raise ValueError("INGRESS_MAX_CONNECTIONS must be positive")
PROXY_PROTOCOL = os.environ.get("INGRESS_PROXY_PROTOCOL", "0") == "1"


async def close(writer):
    writer.close()
    with contextlib.suppress(OSError, TimeoutError):
        await asyncio.wait_for(writer.wait_closed(), 2)


async def relay(reader, writer, port, prefix=b""):
    upstream, outlet = await asyncio.wait_for(
        asyncio.open_connection("127.0.0.1", port), 4
    )

    async def copy(source, target):
        while chunk := await source.read(65536):
            target.write(chunk)
            await target.drain()

    outgoing = incoming = None
    try:
        if prefix:
            outlet.write(prefix)
            await outlet.drain()
        outgoing = asyncio.create_task(copy(reader, outlet))
        incoming = asyncio.create_task(copy(upstream, writer))
        done, _ = await asyncio.wait((outgoing, incoming), return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    finally:
        tasks = [task for task in (outgoing, incoming) if task]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await close(outlet)


async def challenge(reader, writer, first):
    header = first + await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 4)
    request = header.split(b"\r\n", 1)[0].split(b" ")
    match = TOKEN_PATH.fullmatch(request[1]) if len(request) == 3 else None
    status = b"404 Not Found"
    body = b"Not found\n"
    if match and request[0] in (b"GET", b"HEAD"):
        token = DATA / "webroot" / ".well-known/acme-challenge" / match[1].decode("ascii")
        try:
            body = token.read_bytes()
            status = b"200 OK"
        except FileNotFoundError:
            pass
    headers = [
        b"HTTP/1.1 " + status,
        b"Content-Type: text/plain",
        b"Content-Length: " + str(len(body)).encode("ascii"),
        b"Connection: close",
        b"\r\n",
    ]
    writer.write(b"\r\n".join(headers) + (body if request[0] != b"HEAD" else b""))
    await writer.drain()


async def run(*, host="0.0.0.0", port=80, backend_port=BACKEND_PORT):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.set_alpn_protocols(["http/1.1"])
    active = 0

    def reload_certificate():
        try:
            context.load_cert_chain(CERT, KEY)
            print("TLS certificate loaded", flush=True)
        except (FileNotFoundError, ssl.SSLError) as error:
            print(f"TLS certificate unavailable: {error}", flush=True)

    async def forward_room(reader, writer):
        try:
            prefix = b""
            if PROXY_PROTOCOL:
                peer = writer.get_extra_info("peername")
                sock = writer.get_extra_info("sockname")
                if peer and sock:
                    proto = "TCP6" if ":" in peer[0] else "TCP4"
                    prefix = f"PROXY {proto} {peer[0]} {sock[0]} {peer[1]} {sock[1]}\r\n".encode("ascii")
            await relay(reader, writer, backend_port, prefix)
        except (OSError, TimeoutError):
            pass
        finally:
            await close(writer)

    reload_certificate()
    if hasattr(signal, "SIGHUP"):
        asyncio.get_running_loop().add_signal_handler(signal.SIGHUP, reload_certificate)
    secure = await asyncio.start_server(
        forward_room, "127.0.0.1", 0, ssl=context, ssl_handshake_timeout=7
    )
    secure_port = secure.sockets[0].getsockname()[1]

    async def dispatch(reader, writer):
        nonlocal active
        if active >= MAX_CONNECTIONS:
            await close(writer)
            return
        active += 1
        try:
            first = await asyncio.wait_for(reader.readexactly(1), 5)
            if first == b"\x16":
                await relay(reader, writer, secure_port, first)
            else:
                await challenge(reader, writer, first)
        except (OSError, TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            pass
        finally:
            active -= 1
            await close(writer)

    public = await asyncio.start_server(dispatch, host, port, limit=8192)
    async with public, secure:
        print("Ingress listening", flush=True)
        await public.serve_forever()


if __name__ == "__main__":
    asyncio.run(run())
