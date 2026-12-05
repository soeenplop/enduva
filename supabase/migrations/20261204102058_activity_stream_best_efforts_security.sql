-- Stream best efforts (task 1.11): the API and file-import worker persist full-stream best efforts on every stream
-- upload/replacement. Hand-written.

grant insert (best_efforts), update (best_efforts) on app.activity_streams to enduva_api, enduva_worker;
