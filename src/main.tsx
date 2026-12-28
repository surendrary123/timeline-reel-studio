import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initPrivacyAnalytics } from './utils/analytics';
import './styles/studio.css';

// Load optional cookieless analytics only when env vars are explicitly configured
initPrivacyAnalytics();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
