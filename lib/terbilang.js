// Angka -> kata (Bahasa Indonesia), untuk baris "Terbilang" di invoice.
// Fungsi yang sama disalin ke public/admin.html (tests/invoice.test.js memastikan keduanya sama).
function terbilang(n) {
  const S = ['', 'Satu', 'Dua', 'Tiga', 'Empat', 'Lima', 'Enam', 'Tujuh', 'Delapan', 'Sembilan', 'Sepuluh', 'Sebelas'];
  const f = (x) => {
    if (x < 12) return S[x];
    if (x < 20) return S[x - 10] + ' Belas';
    if (x < 100) return S[Math.floor(x / 10)] + ' Puluh' + (x % 10 ? ' ' + S[x % 10] : '');
    if (x < 200) return 'Seratus' + (x - 100 ? ' ' + f(x - 100) : '');
    if (x < 1000) return S[Math.floor(x / 100)] + ' Ratus' + (x % 100 ? ' ' + f(x % 100) : '');
    if (x < 2000) return 'Seribu' + (x - 1000 ? ' ' + f(x - 1000) : '');
    if (x < 1e6) return f(Math.floor(x / 1000)) + ' Ribu' + (x % 1000 ? ' ' + f(x % 1000) : '');
    if (x < 1e9) return f(Math.floor(x / 1e6)) + ' Juta' + (x % 1e6 ? ' ' + f(x % 1e6) : '');
    if (x < 1e12) return f(Math.floor(x / 1e9)) + ' Miliar' + (x % 1e9 ? ' ' + f(x % 1e9) : '');
    return f(Math.floor(x / 1e12)) + ' Triliun' + (x % 1e12 ? ' ' + f(x % 1e12) : '');
  };
  const v = Math.round(Math.abs(Number(n) || 0));
  return (v === 0 ? 'Nol' : f(v)) + ' Rupiah';
}
module.exports = { terbilang };
