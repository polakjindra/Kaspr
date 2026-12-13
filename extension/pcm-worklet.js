// Batches microphone samples into ~128 ms chunks.
class Pcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(2048);
    this.length = 0;
    this.port.onmessage = () => {
      this.send();
      this.port.postMessage('flushed');
    };
  }

  send() {
    if (!this.length) return;
    this.port.postMessage(this.buffer.slice(0, this.length));
    this.length = 0;
  }

  process([input]) {
    const channel = input[0];
    if (channel) {
      this.buffer.set(channel, this.length);
      this.length += channel.length;
      if (this.length >= this.buffer.length) this.send();
    }
    return true;
  }
}
registerProcessor('pcm', Pcm);
