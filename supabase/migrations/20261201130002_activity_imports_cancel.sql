-- File imports (task 1.4a, ADR-0003 → File import): withdrawing the health-data consent cancels the user's imports
-- that haven't been parsed (`failed` with `consent_required`), in the withdrawal's own transaction. Hand-written.

grant update (status, error) on app.activity_imports to enduva_api;
