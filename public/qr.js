// Compact byte-mode QR encoder (error correction level L, versions 1–5).
// Kept local and dependency-free so short links work without a third-party QR service.
(() => {
  const BLOCKS = { 1: [19, 7], 2: [34, 10], 3: [55, 15], 4: [80, 20], 5: [108, 26] };
  const multiply = (left, right) => {
    let product = 0;
    while (right) {
      if (right & 1) product ^= left;
      left <<= 1;
      if (left & 0x100) left ^= 0x11d;
      right >>>= 1;
    }
    return product;
  };

  function reedSolomon(data, degree) {
    let generator = [1];
    let alpha = 1;
    for (let root = 0; root < degree; root += 1) {
      const next = Array(generator.length + 1).fill(0);
      generator.forEach((coefficient, index) => {
        next[index] ^= coefficient;
        next[index + 1] ^= multiply(coefficient, alpha);
      });
      generator = next;
      alpha = multiply(alpha, 2);
    }
    const remainder = Array(degree).fill(0);
    for (const value of data) {
      const factor = value ^ remainder[0];
      remainder.shift(); remainder.push(0);
      for (let index = 0; index < degree; index += 1) remainder[index] ^= multiply(generator[index + 1], factor);
    }
    return remainder;
  }

  function appendBits(target, value, length) {
    for (let bit = length - 1; bit >= 0; bit -= 1) target.push((value >>> bit) & 1);
  }

  function makeCodewords(value) {
    const bytes = Array.from(new TextEncoder().encode(value));
    const version = Object.keys(BLOCKS).map(Number).find(candidate => 4 + 8 + bytes.length * 8 <= BLOCKS[candidate][0] * 8);
    if (!version) throw new Error('QR content is too long.');
    const [dataCapacity, eccCount] = BLOCKS[version];
    const bits = [];
    appendBits(bits, 0b0100, 4);
    appendBits(bits, bytes.length, 8);
    bytes.forEach(byte => appendBits(bits, byte, 8));
    const limit = dataCapacity * 8;
    for (let count = Math.min(4, limit - bits.length); count > 0; count -= 1) bits.push(0);
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let index = 0; index < bits.length; index += 8) data.push(bits.slice(index, index + 8).reduce((out, bit) => (out << 1) | bit, 0));
    for (let pad = 0; data.length < dataCapacity; pad += 1) data.push(pad % 2 ? 0x11 : 0xec);
    return { version, words: data.concat(reedSolomon(data, eccCount)) };
  }

  function matrixFor(value) {
    const { version, words } = makeCodewords(value);
    const size = 17 + version * 4;
    const matrix = Array.from({ length: size }, () => Array(size).fill(null));
    const set = (x, y, dark) => { if (x >= 0 && y >= 0 && x < size && y < size) matrix[y][x] = dark; };
    const finder = (x, y) => {
      for (let dy = -1; dy <= 7; dy += 1) for (let dx = -1; dx <= 7; dx += 1) {
        const inside = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
        const edge = dx === 0 || dx === 6 || dy === 0 || dy === 6;
        const center = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4;
        set(x + dx, y + dy, inside && (edge || center));
      }
    };
    finder(0, 0); finder(size - 7, 0); finder(0, size - 7);

    if (version > 1) {
      const center = 4 * version + 10;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        set(center + dx, center + dy, distance !== 1);
      }
    }
    for (let index = 8; index < size - 8; index += 1) {
      if (matrix[6][index] === null) set(index, 6, index % 2 === 0);
      if (matrix[index][6] === null) set(6, index, index % 2 === 0);
    }

    // Format slots are reserved before data is mapped.
    for (let index = 0; index <= 8; index += 1) { set(8, index, false); set(index, 8, false); }
    for (let index = 0; index < 8; index += 1) set(size - 1 - index, 8, false);
    for (let index = 8; index < 15; index += 1) set(8, size - 15 + index, false);
    set(8, size - 8, true);

    const dataBits = words.flatMap(word => Array.from({ length: 8 }, (_, index) => (word >>> (7 - index)) & 1));
    let bitIndex = 0, upward = true;
    for (let right = size - 1; right > 0; right -= 2) {
      if (right === 6) right -= 1;
      for (let step = 0; step < size; step += 1) {
        const y = upward ? size - 1 - step : step;
        for (let offset = 0; offset < 2; offset += 1) {
          const x = right - offset;
          if (matrix[y][x] !== null) continue;
          const bit = dataBits[bitIndex++] || 0;
          set(x, y, bit ^ (((x + y) % 2) === 0 ? 1 : 0));
        }
      }
      upward = !upward;
    }

    // EC level L (01), mask pattern 0.
    const formatData = 0b01000;
    let remainder = formatData << 10;
    for (let bit = 14; bit >= 10; bit -= 1) if ((remainder >>> bit) & 1) remainder ^= 0x537 << (bit - 10);
    const format = ((formatData << 10) | remainder) ^ 0x5412;
    for (let index = 0; index <= 5; index += 1) set(8, index, ((format >>> index) & 1) === 1);
    set(8, 7, ((format >>> 6) & 1) === 1); set(8, 8, ((format >>> 7) & 1) === 1); set(7, 8, ((format >>> 8) & 1) === 1);
    for (let index = 9; index < 15; index += 1) set(14 - index, 8, ((format >>> index) & 1) === 1);
    for (let index = 0; index < 8; index += 1) set(size - 1 - index, 8, ((format >>> index) & 1) === 1);
    for (let index = 8; index < 15; index += 1) set(8, size - 15 + index, ((format >>> index) & 1) === 1);
    set(8, size - 8, true);
    return matrix;
  }

  function toSVG(value) {
    const matrix = matrixFor(value), size = matrix.length, extent = size + 8;
    const cells = [];
    matrix.forEach((row, y) => row.forEach((dark, x) => { if (dark) cells.push(`M${x + 4} ${y + 4}h1v1h-1z`); }));
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${extent} ${extent}" role="img" aria-label="QR code for short link" shape-rendering="crispEdges"><rect width="${extent}" height="${extent}" fill="#fff"/><path d="${cells.join('')}" fill="#111"/></svg>`;
  }

  window.BrieflyQR = { toSVG };
})();
