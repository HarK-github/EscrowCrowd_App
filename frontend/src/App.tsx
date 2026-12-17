import { ToastProvider } from './components/Toast';
import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { StellarProvider } from './context/StellarContext';
import { CopilotProvider } from './context/CopilotContext';
import { GlobalCopilotDock } from './components/GlobalCopilotDock';
import { LandingPage } from './pages/LandingPage';
import { DashboardPage } from './pages/DashboardPage';

// Import CSS
import '@fontsource/inter/300.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/800.css';
import '@fontsource/inter/900.css';

function App() {
  return (
    <ToastProvider>
      <StellarProvider>
        <CopilotProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/" element={<LandingPage />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            <GlobalCopilotDock />
          </BrowserRouter>
        </CopilotProvider>
      </StellarProvider>
    </ToastProvider>
  );
}

export default App;
