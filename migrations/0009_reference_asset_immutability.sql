CREATE TRIGGER IF NOT EXISTS reference_assets_immutable_update
BEFORE UPDATE ON reference_assets
BEGIN
  SELECT RAISE(ABORT, 'reference_assets_immutable');
END;

CREATE TRIGGER IF NOT EXISTS reference_assets_immutable_delete
BEFORE DELETE ON reference_assets
BEGIN
  SELECT RAISE(ABORT, 'reference_assets_immutable');
END;
