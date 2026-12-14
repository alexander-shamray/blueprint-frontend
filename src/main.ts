import { bootstrapApplication } from '@angular/platform-browser';
import { addIcons } from 'ionicons';
import {
  alertCircleOutline,
  cartOutline,
  chatbubblesOutline,
  checkmarkOutline,
  closeOutline,
  cloudOfflineOutline,
  cloudUploadOutline,
  cubeOutline,
  fileTrayOutline,
  gridOutline,
  personOutline,
  receiptOutline,
} from 'ionicons/icons';
import { appConfig } from './app/app.config';
import { App } from './app/app';

/**
 * Every icon an `<ion-icon name="…">` in the application names. One missing here
 * renders nothing: `ion-icon` bundles none of them, and this build publishes no
 * SVG files for it to fetch by name.
 */
addIcons({
  alertCircleOutline,
  cartOutline,
  chatbubblesOutline,
  checkmarkOutline,
  closeOutline,
  cloudOfflineOutline,
  cloudUploadOutline,
  cubeOutline,
  fileTrayOutline,
  gridOutline,
  personOutline,
  receiptOutline,
});

bootstrapApplication(App, appConfig).catch((err) => console.error(err));
