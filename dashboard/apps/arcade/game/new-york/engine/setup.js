// What Skyline Roam sets about itself before the engine reads anything: imported first by main.js.
import english from '../../../messages/en-US/new-york.json';
import { configureShooter } from '../../../engine/shooter/config.js';
import { setFallbackCatalog } from '../../../engine/shooter/i18n.js';

setFallbackCatalog(english);
configureShooter({ storagePrefix: 'nyc' });
