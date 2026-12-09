# ADR-0008: Forward-compatible response enums

- **Status:** Proposed (issue [#128](https://github.com/soeenplop/enduva/issues/128)). Becomes Accepted when
  the PR merges under the normal merge rules ([`AGENTS.md` → Merging](../../AGENTS.md#merging), W12).
- **Date:** 2026-12-09
- **Decisions affected:** [`02-architecture.md` → API design](../plan/02-architecture.md#api-design)

## Context

The generated Swift client represents closed OpenAPI string enums as raw-value `Codable` enums. An unfamiliar string
fails decoding of the enclosing payload, including when the field is optional. This can prevent a shipped app from
reading an entire response after the server adds a value. Enduva pins Apple's Swift OpenAPI Generator to 1.14.4.
Its [schema enum translator](https://github.com/apple/swift-openapi-generator/blob/1.14.4/Sources/_OpenAPIGeneratorCore/Translator/CommonTranslations/translateRawEnum.swift)
generates these enums without an unknown case.

## Options

| Option | Effect |
| --- | --- |
| Open response strings with known values in the description | OpenAPI validation and generated client types accept future strings. Application code handles familiar values and fallbacks explicitly. |
| `x-extensible-enum` | A vendor extension has no OpenAPI validation effect. The pinned Swift generator does not use it to make an `enum` decode unknown values. |
| Swift `unknown(String)` decoding on a closed schema | Custom decoding can preserve the value in Swift, but the schema and other clients still see a closed set. Generated decoding would have to change at the wire boundary. A wrapper around an already decoded enum or a switch default runs too late. |
| Add cases to a closed schema or introduce `/v2` for each addition | Adding a case breaks existing decoders. A new API version can preserve the old contract, with the cost of serving and supporting both versions. |

## Decision

Use plain OpenAPI `type: string` for response vocabularies that can grow. List current known values and their meaning
in the field or schema description. Use `enum` for response sets only when the values are intentionally fixed for that
API version. Where requests and responses share a schema, split their definitions as needed so request validation still
rejects unsupported values. Server domain types and persistence constraints can remain strict.

Clients decode open values as strings and retain the original value where they store or forward response data. At
the application boundary, a typed mapping may use `unknown(String)` to retain the raw value. For example, an unrecognised
locale can use the app's display-language fallback while preserving the stored locale. An unrecognised serving unit
can leave the rest of the entry readable and disable calculations that need a known unit. Unknown roles grant no
client-side privileges, and permission checks remain server-side. Clients must avoid copying an unfamiliar response
value into a request field that accepts only known values.

A new value on an open response field is additive in `/v1` when existing clients can safely use the rest of the payload.
Keep the meaning of existing values stable. When a change needs different client behaviour, expose it through a
separate opt-in contract or a new API version and preserve the existing `/v1` behaviour for shipped clients. A value
outside a released closed response set requires that same compatibility boundary.

## Consequences

- Before G2, audit all response schemas, including nested and shared components. Migrate extensible closed fields
  such as `locale`, `sex`, `role`, `ServingUnit`, `DiaryMeal` and `ActivitySource`. Record any sets kept closed and
  why their values are fixed for `/v1`.
- Regenerate the OpenAPI document and clients, and update consumers that currently switch exhaustively over those
  generated enums. Keep existing wire strings, field presence and nullability during the migration.
- Verify with an actual generated Swift client frozen at the release baseline that a representative response with
  an unfamiliar value still decodes, preserves the raw value and uses the intended application fallback. Verify that
  request validation still rejects unsupported values. Complete the migration and verification before the first
  external release. Until then, keep serving the existing closed sets to clients that still depend on them.
