import { requireOptionalNativeModule } from 'expo';
import type { FocusGuardNativeModule } from './src/FocusGuard.types';

export * from './src/FocusGuard.types';

const FocusGuard = requireOptionalNativeModule<FocusGuardNativeModule>('FocusGuard');

export default FocusGuard;
