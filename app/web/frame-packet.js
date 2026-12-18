export function framePacket(id, sample, width, height, format, bytes, buffer) {
  const size = 21 + bytes.byteLength;
  const packet = buffer?.byteLength === size ? buffer : new Uint8Array(size);
  const view = new DataView(packet.buffer);
  view.setUint32(0, id, true);
  view.setFloat64(4, sample, true);
  view.setUint32(12, width, true);
  view.setUint32(16, height, true);
  packet[20] = format === 'i420' ? 1 : 0;
  packet.set(bytes, 21);
  return packet;
}
