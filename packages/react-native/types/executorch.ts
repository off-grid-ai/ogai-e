import type * as Library from 'react-native-executorch';
import type { Pictures } from '../src/label';
import type { Voices } from '../src/speech/kokoro';

// The parts of react-native-executorch this package calls, held against the library's own types. An update that
// renames or reshapes one of them stops the typecheck here.
type Has<Real extends Slice, Slice> = Real;
export type Checked = [Has<typeof Library, Voices>, Has<typeof Library, Pictures>];
