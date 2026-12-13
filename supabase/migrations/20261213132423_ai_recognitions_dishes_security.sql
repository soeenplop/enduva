-- AI food recognition with dishes (#612): the API marks a recognition whose client reads dishes (`dishes = '[]'`),
-- the worker writes the dish groups of the first and the refined estimate, and the first estimate as the refinement
-- sees it. Hand-written.
grant insert (dishes) on app.ai_recognitions to enduva_api;
grant update (dishes, refined_dishes, estimate) on app.ai_recognitions to enduva_worker;
