// Three seconds of gated tone with silence at both ends. The renderer must decode the bytes.
export function makeTestWav() {
    const rate = 16000, samples = 3 * rate
    const bytes = Buffer.alloc(44 + samples * 2)
    bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
    bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
    bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28)
    bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40)
    for (let i = 2000; i < samples - 2000; i++) {
        const amplitude = Math.abs(Math.sin(i / 2200)) ** 3 * (0.55 + 0.45 * Math.cos(i / 600))
        bytes.writeInt16LE(Math.round(30000 * amplitude * Math.sin(i * 440 * 2 * Math.PI / rate)), 44 + i * 2)
    }
    return bytes
}
