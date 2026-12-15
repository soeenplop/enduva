import { useState } from 'react';

// Generic foods have no package photo. Keep illustrations distinct from OFF photography.
const symbols: readonly [RegExp, string][] = [
  [/blueberr|heidelbeer/i, '🫐'],
  [/erdbeer|strawberr/i, '🍓'],
  [/apfel|apple/i, '🍎'],
  [/banan/i, '🍌'],
  [/orange|mandarin/i, '🍊'],
  [/brot|bread|brötchen/i, '🍞'],
  [/milch|milk|joghurt|yogurt/i, '🥛'],
  [/käse|cheese/i, '🧀'],
  [/hühnerei|\beggs?\b/i, '🥚'],
  [/reis\b|\brice\b/i, '🍚'],
  [/hafer|oat/i, '🥣'],
  [/nudel|pasta|spaghetti/i, '🍝'],
  [/kartoffel|potato/i, '🥔'],
  [/tomat/i, '🍅'],
  [/karotte|möhre|carrot/i, '🥕'],
  [/fisch|fish|salmon|lachs/i, '🐟'],
  [/huhn|hähnchen|chicken/i, '🍗'],
  [/kaffee|coffee/i, '☕'],
  [/schokolad|chocolate/i, '🍫'],
];

export function FoodPicture({
  name,
  imageUrl,
  large = false,
}: Readonly<{ name: string; imageUrl?: string | undefined; large?: boolean }>) {
  const [failed, setFailed] = useState<string>();
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-muted ${large ? 'size-24 text-4xl' : 'size-12 text-2xl'}`}
    >
      {imageUrl && failed !== imageUrl ? (
        <img
          src={imageUrl}
          alt=""
          className="size-full object-contain"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(imageUrl)}
        />
      ) : (
        (symbols.find(([pattern]) => pattern.test(name))?.[1] ?? '🍽️')
      )}
    </span>
  );
}
