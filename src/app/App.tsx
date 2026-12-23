import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';

import { MobileExamplePage } from '@/features/mobile/MobileExamplePage';
import { MobilePage } from '@/features/mobile/MobilePage';
import { WebPage } from '@/features/web/WebPage';

import { AppShell } from './AppShell';

const AiPage = lazy(() => import('@/features/ai/AiPage'));

// Old quick links path; keeps the query and the #response= fragment of a wallet answer.
const LegacyQuickLinks = () => {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: '/mobile/example', search, hash }} replace />;
};

export const App = () => (
  <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<WebPage />} />
        <Route path="ai" element={<Suspense fallback={<p role="status">Loading chat…</p>}><AiPage /></Suspense>} />
        <Route path="mobile" element={<MobilePage />} />
        <Route path="mobile/example" element={<MobileExamplePage />} />
        <Route path="mobile/gnoswap" element={<LegacyQuickLinks />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  </BrowserRouter>
);
