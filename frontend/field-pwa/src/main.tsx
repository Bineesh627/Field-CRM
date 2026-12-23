import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { applyTheme, savedTheme } from '../../design/theme.js';
import { App } from './app.js';
import { field } from './controller.js';
import './styles.css';
import { I18nProvider } from './ui.js';

applyTheme(savedTheme());
void field.start();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter basename="/field">
      <I18nProvider><App /></I18nProvider>
    </BrowserRouter>
  </StrictMode>,
);
