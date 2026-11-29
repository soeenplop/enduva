import { writeFileSync } from 'node:fs';
import { fjord } from './dist/fjord.js';
import { tokens } from './dist/tokens.js';

function properties(prefix, group, values) {
  return Object.entries(values)
    .map(([key, value]) => {
      const name = key.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());
      return `  --${prefix}-${group}-${name}: ${value};`;
    })
    .join('\n');
}

/** CSS variables `--<prefix>-<group>-<name>`; colors follow the system's light/dark setting or `data-theme`. */
function stylesheet(prefix, { colors, ...shared }) {
  const scales = Object.entries(shared)
    .map(([group, values]) => properties(prefix, group, values))
    .join('\n');
  const theme = (mode) => `  color-scheme: ${mode};\n${properties(prefix, 'color', colors[mode])}`;
  return `:root {
${scales}
}

:root, [data-theme="light"] {
${theme('light')}
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme]) {
${theme('dark').replace(/^/gm, '  ')}
  }
}

[data-theme="dark"] {
${theme('dark')}
}
`;
}

writeFileSync(new URL('./dist/tokens.css', import.meta.url), stylesheet('enduva', tokens));
writeFileSync(new URL('./dist/fjord.css', import.meta.url), stylesheet('fjord', fjord));
