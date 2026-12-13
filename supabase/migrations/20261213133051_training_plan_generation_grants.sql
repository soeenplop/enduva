-- AI plan generation (task 4.2): the API inserts generated plans with their prompt and model. Both are set once on
-- insert and never updated. Hand-written.

grant insert (ai_prompt, ai_model) on app.training_plans to enduva_api;
