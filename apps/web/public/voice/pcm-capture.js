// Mono PCM at the AudioContext's 16 kHz. Flush the last partial block on stop.
class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(8192);
    this.used = 0;
    this.finished = false;
    this.paused = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'resume') { this.paused = false; return; }
      if (data === 'pause') { this.paused = true; this.flush(); return; }
      this.finished = true;
      this.flush();
      this.port.postMessage(null);
    };
  }
  flush() {
    if (!this.used) return;
    const data = this.buffer.slice(0, this.used);
    this.port.postMessage(data.buffer, [data.buffer]);
    this.used = 0;
  }
  process(inputs) {
    if (this.finished) return false;
    if (this.paused) return true;
    const channel = inputs[0][0];
    if (channel) {
      for (const sample of channel) {
        this.buffer[this.used++] = Math.round(Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 32768 : 32767));
        if (this.used === this.buffer.length) this.flush();
      }
    }
    return true;
  }
}
registerProcessor('vault-pcm-capture', PcmCapture);
