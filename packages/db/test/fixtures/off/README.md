# Open Food Facts fixture

`products.jsonl` holds 12 of the most scanned Open Food Facts products sold in Germany, in the JSONL dump format,
reduced to the fields the importer reads (plus `countries_tags`, `unique_scans_n` and `last_modified_t`, which it
filters and ranks by) and to the nutrients per 100 g it keeps.

Source: © Open Food Facts contributors, https://world.openfoodfacts.org, database licensed under
[ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), contents under
[DbCL 1.0](https://opendatacommons.org/licenses/dbcl/1-0/). Changes: a subset of the products and their fields.
