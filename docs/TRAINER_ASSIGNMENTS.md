# Trainer, penugasan, dan honor

Data trainer berasal dari rtiinstitute.id dan hanya diperbaiki di sana. RTICORE memakai data yang sama untuk penugasan dan honor di `/erp/trainers`.

## Alur dan peran
| Langkah | Peran | Grant pada legal entity |
|---|---|---|
| Membuat, menutup, atau membatalkan penugasan | Admin | `hr` |
| Menyetujui penugasan | Approver, bukan pembuatnya | `hr` |
| Mengajukan honor dari penugasan yang selesai | Finance | `finance_ap` |
| Menyetujui honor | Approver, bukan pengajunya | `finance_ap` |
| Mencatat tanggal transfer dan referensi bank | Finance, bukan penyetujunya | `finance_ap` |

- Trainer tidak dapat memiliki dua penugasan yang disetujui pada tanggal yang sama.
- Nilai honor dihitung sistem: hari mengajar dikali honor per hari. Finance mengisi jenis dan nilai potongan pajak.
- Rekening hanya disimpan sebagai bank, nama pemilik, dan empat digit terakhir. Nomor lengkap dan NPWP tetap di arsip Finance.
- RTICORE tidak mentransfer uang dan tidak membuat jurnal otomatis. Jurnal honor dibuat di General Ledger seperti biaya lain.
- Aturan di atas dijaga di API dan di trigger database. Setiap aksi tercatat di `rticore_operations_events` tanpa data pribadi.

## API penerima
`POST /api/erp/trainer-sync`, kontrak `rti-trainer/1` di `src/lib/trainer-contract.ts`, dengan `Authorization: Bearer`. Rute menolak permintaan dari peramban, mati selama `RTI_TRAINER_SYNC_TOKEN` kosong, aman diulang, dan menolak revisi yang lebih lama. Status `erased` mengosongkan kontak trainer, sedangkan nama pada penugasan lama tetap sebagai bukti honor.

## Mengaktifkan (memerlukan persetujuan perubahan database produksi)
1. Pastikan ada backup terbaru yang sudah dibuktikan dapat dipulihkan.
2. Jalankan `deployment/hostinger/migrations/0095_trainer_assignments.sql` di staging memakai runner migrasi, lalu uji alur di atas.
3. Setelah disetujui, jalankan migrasi yang sama di produksi memakai role pemilik skema.
4. Beri role aplikasi hak minimum:
   `GRANT SELECT, INSERT, UPDATE ON rticore_trainers, rticore_trainer_assignments, rticore_trainer_fees TO <role_aplikasi>;`
5. Setel `RTI_TRAINER_SYNC_TOKEN` (acak, minimal 32 karakter, sama dengan token di rtiinstitute.id), lalu restart.
6. Pastikan staf terkait punya grant `hr` atau `finance_ap` di Organization & ERP Access.

Sebelum migrasi diterapkan, halaman menampilkan pesan bahwa modul belum aktif. Modul lain tidak terpengaruh.

## Mundur
Kosongkan `RTI_TRAINER_SYNC_TOKEN` lalu restart untuk menghentikan penerimaan data. Tabel boleh dibiarkan.
