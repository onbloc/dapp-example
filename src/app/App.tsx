import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';

import { MobileExamplePage } from '@/features/mobile/MobileExamplePage';
import { MobilePage } from '@/features/mobile/MobilePage';
import { WebPage } from '@/features/web/WebPage';

import { AppShell } from './AppShell';

// Old quick links path; keeps ?response= so a pending wallet answer still lands.
const LegacyQuickLinks = () => <Navigate to={{ pathname: '/mobile/example', search: useLocation().search }} replace />;

export const App = () => (
  <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<WebPage />} />
        <Route path="mobile" element={<MobilePage />} />
        <Route path="mobile/example" element={<MobileExamplePage />} />
        <Route path="mobile/gnoswap" element={<LegacyQuickLinks />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  </BrowserRouter>
);
