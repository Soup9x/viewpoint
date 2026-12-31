import '@fontsource-variable/inter/index.css';
import '@fontsource-variable/oxanium/index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles.css';
import { Console } from './Console.tsx';
import './console.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Console />
  </StrictMode>,
);
