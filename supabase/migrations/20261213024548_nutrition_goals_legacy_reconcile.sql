-- Hand-written (#515, contract step for #496). An API version from before #496 that was still running after the
-- expand backfill (20261208225811) wrote only dynamic_mode and training_energy_factor, so its goals can carry activity
-- settings the current API doesn't read. The current API always writes the old columns as the mapping of the new ones
-- (estimate → off; measure → full at share 1, otherwise partial with the share). Rows where they disagree were last
-- saved by the old API: derive the new columns from the old ones again, exactly as the expand backfill did. The next
-- migration lets the API stop writing dynamic_mode; a later one drops both columns.
UPDATE "app"."nutrition_goals" SET
  "activity_source" = case when "dynamic_mode" = 'off' then 'estimate' else 'measure' end,
  "active_energy_share" = case "dynamic_mode" when 'partial' then 0.5 when 'full' then 1 else 0.7 end,
  "active_energy_window_days" = case when "dynamic_mode" = 'off' then 7 else 1 end
WHERE ("dynamic_mode" is distinct from (
      case when "activity_source" = 'estimate' then 'off' when "active_energy_share" = 1 then 'full' else 'partial' end
    )
    OR "training_energy_factor" is distinct from (
      case when "activity_source" = 'estimate' then null else "active_energy_share" end
    ))
  -- Strictly a no-op for rows that already hold the derived settings (such as a `partial` row without a factor that
  -- an earlier run fixed), so a rerun changes nothing and keeps updated_at.
  AND ("activity_source", "active_energy_share", "active_energy_window_days") is distinct from (
    case when "dynamic_mode" = 'off' then 'estimate' else 'measure' end,
    case "dynamic_mode" when 'partial' then 0.5 when 'full' then 1 else 0.7 end,
    case when "dynamic_mode" = 'off' then 7 else 1 end
  );
