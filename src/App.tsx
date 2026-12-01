import { useEffect } from 'react';
import { HashRouter, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { AuthProvider } from '@/contexts/AuthContext';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';

// Main website sections
import Navbar from './components/Navbar';
import Footer from './components/Footer';
import Hero from './sections/Hero';
import About from './sections/About';
import Testimonial from './sections/Testimonial';
import Trips from './sections/Trips';
import Gallery from './sections/Gallery';
import Pricing from './sections/Pricing';
import FAQ from './sections/FAQ';
import ContactAndSignup from './sections/ContactAndSignup';
import Newsletter from './sections/Newsletter';

// Admin pages
import AdminLogin from './pages/admin/AdminLogin';
import AdminDashboard from './pages/admin/AdminDashboard';

// Legal pages
import CookiePolicy from './pages/CookiePolicy';
import PrivacyPolicy from './pages/PrivacyPolicy';
import AlgemeneVoorwaarden from './pages/AlgemeneVoorwaarden';
import BevestigReis, { BEVESTIGING_STORAGE_KEY, type StoredBevestigingSession } from './pages/BevestigReis';

// Main website component
function MainWebsite() {
  const navigate = useNavigate();

  // Als Mollie de bezoeker terugstuurt naar de homepage (/), stuur dan direct door naar /bevestig
  // zodat hun betaling automatisch wordt bevestigd en "IT'S OFFICIAL! YOU'RE IN!" verschijnt.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(BEVESTIGING_STORAGE_KEY);
      if (!raw) return;
      const session: StoredBevestigingSession = JSON.parse(raw);
      const isFresh =
        typeof session.startedAt === 'number' &&
        Date.now() - session.startedAt < 2 * 60 * 60 * 1000;

      if (session.pendingPayment && isFresh && session.inschrijvingId) {
        navigate('/bevestig', { replace: true });
      }
    } catch {
      // Ignore corrupt localStorage
    }
  }, [navigate]);

  return (
    <div className="min-h-screen bg-white">
      <Navbar />
      <main>
        <Hero />
        <About />
        <Testimonial />
        <Trips />
        <Gallery />
        <Pricing />
        <ContactAndSignup />
        <FAQ />
        <Newsletter />
      </main>
      <Footer />
    </div>
  );
}

function App() {
  return (
    <AuthProvider>
      <HashRouter>
        <Routes>
          {/* Main website routes */}
          <Route path="/" element={<MainWebsite />} />

          {/* Legal & confirmation pages */}
          <Route path="/cookiebeleid" element={<CookiePolicy />} />
          <Route path="/privacybeleid" element={<PrivacyPolicy />} />
          <Route path="/algemene-voorwaarden" element={<AlgemeneVoorwaarden />} />
          <Route path="/bevestig" element={<BevestigReis />} />

          {/* Admin routes */}
          <Route path="/admin/login" element={<AdminLogin />} />
          <Route 
            path="/admin" 
            element={
              <ProtectedRoute>
                <AdminDashboard />
              </ProtectedRoute>
            } 
          />
          
          {/* Redirect /admin/* to /admin for now */}
          <Route path="/admin/*" element={<Navigate to="/admin" replace />} />
          
          {/* Catch all - redirect to home */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </HashRouter>
    </AuthProvider>
  );
}

export default App;
