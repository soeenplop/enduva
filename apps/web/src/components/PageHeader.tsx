import type { ReactNode } from 'react';

/**
 * A signed-in page's header after the Stitch web screens: the `h1` (`headline-md`), a muted line under it and the
 * page's actions on the right. From `lg` it is the 64 px bar across the top of the content column, with a bottom
 * outline (it bleeds over `main`'s 32 px padding); below `lg` it is the first row of the page.
 */
export function PageHeader({
  id,
  title,
  subtitle,
  actions,
}: Readonly<{ id: string; title: string; subtitle?: ReactNode; actions?: ReactNode }>) {
  return (
    <header className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 lg:-mx-8 lg:-mt-8 lg:mb-8 lg:min-h-16 lg:border-b lg:border-border lg:px-8 lg:py-2">
      <div className="flex min-w-0 flex-col">
        <h1 id={id} className="text-title leading-[1.875rem] font-bold">
          {title}
        </h1>
        {subtitle !== undefined && <p className="min-h-[1.125rem] text-small text-muted">{subtitle}</p>}
      </div>
      {actions !== undefined && <div className="flex shrink-0 items-center gap-4">{actions}</div>}
    </header>
  );
}
