-- Limited, independently corroborated public reference; never marks national master ready.
CREATE TABLE IF NOT EXISTS public.rticore_postal_verified_subset (
 region_code text PRIMARY KEY CHECK (region_code ~ '^[0-9]{2}\.[0-9]{2}\.[0-9]{2}\.[12][0-9]{3}$'),
 postal_code text NOT NULL CHECK (postal_code ~ '^[0-9]{5}$'),
 province_code text NOT NULL, province_name text NOT NULL,
 regency_code text NOT NULL, regency_name text NOT NULL,
 district_code text NOT NULL, district_name text NOT NULL,
 village_name text NOT NULL, village_kind text NOT NULL CHECK(village_kind IN ('Desa','Kelurahan')),
 postal_evidence text NOT NULL CHECK(postal_evidence LIKE 'https://%'),
 region_evidence text NOT NULL CHECK(region_evidence LIKE 'https://%'),
 verified_at timestamptz NOT NULL DEFAULT now(),
 CHECK(left(region_code,2)=province_code AND left(region_code,5)=regency_code AND left(region_code,8)=district_code),
 CHECK(substring(region_code,10,1)=CASE village_kind WHEN 'Kelurahan' THEN '1' ELSE '2' END)
);
CREATE INDEX IF NOT EXISTS rticore_postal_verified_subset_postal_idx ON public.rticore_postal_verified_subset(postal_code);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.rticore_postal_verified_subset FROM rticore_app;
GRANT SELECT ON public.rticore_postal_verified_subset TO rticore_app;
INSERT INTO public.rticore_postal_verified_subset(region_code,postal_code,province_code,province_name,regency_code,regency_name,district_code,district_name,village_name,village_kind,postal_evidence,region_evidence) VALUES
('32.73.19.1001','40111','32','Jawa Barat','32.73','Kota Bandung','32.73.19','Sumur Bandung','Braga','Kelurahan','https://disnaker.bandung.go.id/detail-loker/2001','https://sipedas.pertanian.go.id/bridgingdesa/index?page=491&sort=namad_bps'),
('36.73.01.1002','42117','36','Banten','36.73','Kota Serang','36.73.01','Serang','Cipare','Kelurahan','https://dinsos.serangkota.go.id/pages/walikota-serang','https://sipedas.pertanian.go.id/bridgingdesa/index?page=679&sort=namad_dagri')
ON CONFLICT (region_code) DO NOTHING;
