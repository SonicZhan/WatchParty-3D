class CinemaVoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.phase = 0;
    this.total = 0;
    this.samples = 0;
    this.offset = 0;
    this.frame = new Int16Array(640);
    this.active = false;
    this.port.onmessage = ({ data }) => {
      if (data === this.active) return;
      this.active = data;
      this.phase = this.total = this.samples = this.offset = 0;
    };
  }

  process(inputs) {
    // A null command permanently retires this instance when its input is released.
    if (this.active === null) return false;
    const channel = inputs[0]?.[0];
    if (!channel || !this.active) return true;
    for (const sample of channel) {
      this.total += sample;
      this.samples++;
      this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      const clamped = Math.max(-1, Math.min(1, this.total / this.samples));
      this.frame[this.offset++] = Math.round(clamped * (clamped < 0 ? 32768 : 32767));
      this.total = this.samples = 0;
      if (this.offset === this.frame.length) {
        const bytes = this.frame.buffer;
        this.port.postMessage(bytes, [bytes]);
        this.frame = new Int16Array(640);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('cinema-voice-capture', CinemaVoiceCapture);
