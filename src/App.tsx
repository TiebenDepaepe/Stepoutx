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

// Legal & confirmation pages
import CookiePolicy from './pages/CookiePolicy';
import PrivacyPolicy from './pages/PrivacyPolicy';
import AlgemeneVoorwaarden from './pages/AlgemeneVoorwaarden';
import BevestigReis from './pages/BevestigReis';

// Main website component
function MainWebsite() {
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

// Vangt terugkeer van Mollie (/?payment_ref=...) direct op en stuurt door naar /#/bevestig?payment_ref=...
// (Markeert NOOIT iets als betaald — BevestigReis verifieert de echte status server-side via Mollie API.)
function MollieReturnBridge() {
  const navigate = useNavigate();

  useEffect(() => {
    const rootParams = new URLSearchParams(window.location.search);
    const paymentRef = rootParams.get('payment_ref');
    if (paymentRef) {
      const targetPath = `/bevestig?payment_ref=${encodeURIComponent(paymentRef)}`;
      const cleanUrl = `${window.location.origin}${window.location.pathname}#${targetPath}`;
      window.history.replaceState(null, '', cleanUrl);
      navigate(targetPath, { replace: true });
    }
  }, [navigate]);

  return null;
}

function App() {
  return (
    <AuthProvider>
      <HashRouter>
        <MollieReturnBridge />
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
