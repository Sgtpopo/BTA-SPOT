-- Migration 001: Add optional staff rejection reason to claims
-- Safe & backward-compatible: nullable column; existing rows remain untouched.
-- Both lostandfound_app and lostandfound_public inherit column access via table-level grants on claims.

ALTER TABLE claims
ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
