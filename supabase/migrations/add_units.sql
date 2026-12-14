-- =============================================================
-- Migration: Unit-based document organization
-- Run this in the Supabase SQL Editor (project ifxyackgjaoxxtebdxjl)
-- =============================================================

-- 1. Units table (active trucks)
CREATE TABLE IF NOT EXISTS public.units (
  id              UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  unit_number     TEXT NOT NULL,
  company_id      TEXT NOT NULL DEFAULT 'carat',
  clickup_task_id TEXT,
  is_active       BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ DEFAULT now()
);

-- 2. Driver-to-unit assignments (supports team drivers on same truck)
CREATE TABLE IF NOT EXISTS public.driver_units (
  id          UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  driver_id   UUID REFERENCES public.drivers(id) ON DELETE CASCADE,
  unit_id     UUID REFERENCES public.units(id) ON DELETE CASCADE,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  assigned_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(driver_id, unit_id)
);

-- 3. Add unit_id to fleet_documents (nullable — existing docs keep working)
ALTER TABLE public.fleet_documents
  ADD COLUMN IF NOT EXISTS unit_id UUID REFERENCES public.units(id);

-- 4. RLS
ALTER TABLE public.units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_units ENABLE ROW LEVEL SECURITY;

CREATE POLICY "admins_all_units" ON public.units FOR ALL
  USING (EXISTS (SELECT 1 FROM public.drivers WHERE id = auth.uid() AND is_admin = true));

CREATE POLICY "admins_all_driver_units" ON public.driver_units FOR ALL
  USING (EXISTS (SELECT 1 FROM public.drivers WHERE id = auth.uid() AND is_admin = true));

CREATE POLICY "drivers_read_units" ON public.units FOR SELECT
  USING (auth.uid() IS NOT NULL);

CREATE POLICY "drivers_read_driver_units" ON public.driver_units FOR SELECT
  USING (auth.uid() IS NOT NULL);

-- 5. Seed active units from ClickUp (Carat + PFT tractors)
INSERT INTO public.units (unit_number, company_id, clickup_task_id) VALUES
  ('127', 'carat', '863h5tgvz'),
  ('130', 'carat', '863h9xyfg'),
  ('138', 'carat', '863h5th1m'),
  ('139', 'carat', '863h5th2p'),
  ('141', 'carat', '863h5th3c'),
  ('142', 'carat', '863h5th3r'),
  ('148', 'carat', '863h5th5m'),
  ('206', 'carat', '86a7pfe8h'),
  ('207', 'carat', '86a6tzub6'),
  ('210', 'carat', '86a6tzutz'),
  ('211', 'carat', '86a1w5xkq'),
  ('203', 'pft',   '863h5w6he')
ON CONFLICT DO NOTHING;

-- 6. Backfill unit_id on existing fleet_documents where vehicle_id matches a unit's clickup_task_id
UPDATE public.fleet_documents d
SET unit_id = u.id
FROM public.units u
WHERE d.unit_id IS NULL
  AND d.vehicle_id IS NOT NULL
  AND d.vehicle_id = u.clickup_task_id;
