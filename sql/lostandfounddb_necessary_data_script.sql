-- ============================================================
-- BTA-SPOT REQUIRED DATA
-- Run this script after the database schema script.
-- ============================================================

-- Categories required by the application.
INSERT INTO categories (name)
SELECT seed.name
FROM (VALUES
    ('IDs and Documents'),
    ('Wallets and Pouches'),
    ('Phones and Gadgets'),
    ('Chargers, Cables and Accessories'),
    ('Keys and Keychains'),
    ('Bags'),
    ('Books and School Supplies'),
    ('Clothing and Wearables'),
    ('Umbrellas'),
    ('Bottles and Food Containers'),
    ('Others')
) AS seed(name)
WHERE NOT EXISTS (
    SELECT 1 FROM categories existing WHERE existing.name = seed.name
);

-- Campus locations used by found items and lost reports.
INSERT INTO locations (name)
VALUES
    ('Library'),
    ('Computer Laboratory'),
    ('Covered Court'),
    ('Canteen'),
    ('Room 101'),
    ('Room 102'),
    ('Room 103'),
    ('Room 104'),
    ('Room 201'),
    ('Room 202'),
    ('Room 203'),
    ('Room 204'),
    ('Room 301'),
    ('Room 302'),
    ('Room 303'),
    ('Room 304'),
    ('AVR 101'),
    ('AVR 102'),
    ('AVR 201'),
    ('AVR 202'),
    ('Main Gate / Guardhouse'),
    ('Student Lounge (Main Gate)'),
    ('Student Lounge (Admin)'),
    ('Student Lounge (Eco Park)'),
    ('Eco-Park'),
    ('Eco-Park Washroom'),
    ('1st Floor Washroom'),
    ('2nd Floor Washroom')
ON CONFLICT (name) DO NOTHING;

-- Note: No default administrator accounts or passwords are seeded here.
-- Generate a bcrypt hash locally with PHP password_hash() and insert your
-- initial super_admin account directly in PostgreSQL (see README.md).
