// Classic scripts share lexical bindings in the sidecar and the DSH module factory.
export const BOARD_CSS = 'cospan-board.css';
export const BOARD_SCRIPTS = [
  'flow-view',
  'dom',
  'icons',
  'format',
  'preferences',
  'actions',
  'details',
  'cards',
  'timeline',
  'page',
  'header',
  'list',
  'poll',
  'board',
].map((name) => `cospan-${name}.js`);
export const SIDECAR_SCRIPTS = [...BOARD_SCRIPTS, 'sidecar-bridge.js'];
