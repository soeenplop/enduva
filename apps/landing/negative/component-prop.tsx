// @expect TS2322 at 6:68
import { LegalDocPage } from '../src/components/LegalDocPage';
import { imprint } from '../src/legal/imprint';

// `title` is a string.
export const page = <LegalDocPage path="/imprint/" texts={imprint} title={42} />;
