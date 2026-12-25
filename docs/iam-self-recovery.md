# Pemulihan akun mandiri (native Business IAM)

Status bawaan: **mati**. Tidak ada migrasi atau pengaturan produksi yang diubah oleh kode ini.

## Cara kerja
Pengguna menerima 8 kode pemulihan saat aktivasi, atau membuatnya di **Menu akun > Keamanan akun**. Kode tidak pernah membuka sesi. Kode hanya menggantikan satu faktor yang hilang dan selalu meminta faktor yang tersisa.

| Situasi | Yang diminta | Hasil |
|---|---|---|
| Lupa password | Kode pemulihan + kode autentikator | Password baru |
| Autentikator hilang | Kode pemulihan + password, lalu kode dari autentikator baru | Autentikator baru |
| Keduanya hilang, atau tidak punya kode | - | Administrator menerbitkan undangan baru |

Setiap pemulihan yang berhasil memakai habis satu kode, mengakhiri semua sesi akun, dan tercatat di `rticore_iam_audit` (`password_recovered` atau `mfa_recovered`). Email tidak dipakai, jadi tidak ada penyedia baru yang memproses data.

## Batas yang berlaku
- Database hanya menyimpan HMAC-SHA256 dari kode. Kuncinya diturunkan dari `RTICORE_IAM_ENCRYPTION_KEY`; mengganti kunci itu membatalkan semua kode.
- Percobaan dengan kode yang salah tidak mengurangi jatah pemilik akun. Pemegang kode yang sah mendapat 10 percobaan faktor kedua per hari.
- Tiket autentikator baru berlaku 10 menit dan batal bila kredensial berubah.
- Belum ada pemberitahuan kepada pemilik akun setelah pemulihan. Tinjau audit secara berkala sampai pemberitahuan tersedia.

## Mengaktifkan (memerlukan persetujuan perubahan database produksi)
1. Pastikan ada backup terbaru yang sudah dibuktikan dapat dipulihkan.
2. Jalankan `deployment/hostinger/migrations/0094_business_iam_recovery.sql` di staging memakai runner migrasi, lalu uji alur di bawah.
3. Setelah disetujui, jalankan migrasi yang sama di produksi memakai role pemilik skema.
4. Beri role aplikasi hak minimum:
   `GRANT SELECT, INSERT, DELETE ON rticore_iam_recovery_codes TO <role_aplikasi>;`
5. Setel `RTICORE_IAM_RECOVERY_ENABLED=1` di environment aplikasi, lalu restart.
6. Uji dengan akun pengujian yang sah: buat kode, ganti password, ganti autentikator, dan pastikan sesi lama berakhir.

## Mundur
Hapus `RTICORE_IAM_RECOVERY_ENABLED` lalu restart. Login, aktivasi, dan pemulihan lewat administrator tetap berjalan. Tabel boleh dibiarkan; `CHECK` audit yang lebih luas tetap cocok dengan versi aplikasi sebelumnya.
