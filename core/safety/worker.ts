import compiled from './filter.wasm';
import { install } from './filter';

// Workers only instantiate modules compiled at deploy time.
install(compiled);
