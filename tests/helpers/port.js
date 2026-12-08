// Minta OS satu port kosong (listen di port 0), supaya file test yang jalan paralel
// tidak berebut port acak yang sama.
const net = require('node:net');
module.exports = function portKosong() {
  return new Promise((ok, gagal) => {
    const s = net.createServer();
    s.unref();
    s.on('error', gagal);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
  });
};
