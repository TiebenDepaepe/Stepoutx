import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import type { Inschrijving } from '@/types/inschrijving';
import { getAllInschrijvingen, getInschrijvingWithMedia, clearSignedUrlCache } from '@/services/inschrijvingenService';
import { getAllNieuwsbriefEmails } from '@/services/nieuwsbriefService';
import type { NieuwsbriefEmail } from '@/services/nieuwsbriefService';
import { InschrijvingList } from '@/components/admin/InschrijvingList';
import { InschrijvingDetail } from '@/components/admin/InschrijvingDetail';
import { EmptyState } from '@/components/admin/EmptyState';
import { EmailList } from '@/components/admin/EmailList';
import { ReizenIndeling } from '@/components/admin/ReizenIndeling';
import { AdminPlanning } from '@/components/admin/AdminPlanning';
import { AdminBetalingen } from '@/components/admin/AdminBetalingen';
import { AdminGeannuleerd, isInschrijvingGeannuleerd } from '@/components/admin/AdminGeannuleerd';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Separator } from '@/components/ui/separator';
import { 
  LogOut,
  Menu,
  X,
  Shield,
  RefreshCw,
  AlertCircle,
  Users,
  Mail,
  Calendar,
  ListTodo,
  CreditCard,
  UserX
} from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';

export default function AdminDashboard() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  
  const [inschrijvingen, setInschrijvingen] = useState<Inschrijving[]>([]);
  const [selectedInschrijving, setSelectedInschrijving] = useState<Inschrijving | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMedia, setIsLoadingMedia] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [selectedImagePath, setSelectedImagePath] = useState<string | null>(null);
  const [selectedVideoPath, setSelectedVideoPath] = useState<string | null>(null);
  const [imageLoadFailed, setImageLoadFailed] = useState(false);
  const [videoLoadFailed, setVideoLoadFailed] = useState(false);
  const [activeView, setActiveView] = useState<'inschrijvingen' | 'reizen' | 'betalingen' | 'geannuleerd' | 'emails' | 'planning'>('reizen');
  const [nieuwsbriefEmails, setNieuwsbriefEmails] = useState<NieuwsbriefEmail[]>([]);
  const [isLoadingEmails, setIsLoadingEmails] = useState(false);

  const fetchInschrijvingen = async () => {
    setIsLoading(true);
    setError(null);

    const { data, error } = await getAllInschrijvingen();

    if (error) {
      setError('Er is een fout opgetreden bij het ophalen van de inschrijvingen.');
      console.error('Error fetching inschrijvingen:', error);
    } else {
      setInschrijvingen(data || []);
    }

    setIsLoading(false);
  };

  const fetchNieuwsbriefEmails = async () => {
    setIsLoadingEmails(true);
    const { data, error } = await getAllNieuwsbriefEmails();
    if (error) {
      console.error('Error fetching nieuwsbrief emails:', error);
    } else {
      setNieuwsbriefEmails(data || []);
    }
    setIsLoadingEmails(false);
  };

  // Fetch inschrijvingen and nieuwsbrief emails on mount
  useEffect(() => {
    fetchInschrijvingen();
    fetchNieuwsbriefEmails();
  }, []);

  const handleRefresh = () => {
    if (activeView === 'inschrijvingen' || activeView === 'reizen' || activeView === 'geannuleerd') {
      fetchInschrijvingen();
    } else {
      fetchNieuwsbriefEmails();
      fetchInschrijvingen(); // needed for inschrijving emails in the email list
    }
  };

  const cancelledCount = (() => {
    const names = new Set<string>();
    for (const item of inschrijvingen) {
      if (isInschrijvingGeannuleerd(item)) {
        const key = (item.naam || '').trim().toLowerCase() || item.id;
        names.add(key);
      }
    }
    return names.size;
  })();

  const handleAssignmentChange = useCallback(
    (
      ids: string[],
      toegewezenReis: string | null,
      updatedRows?: Array<{
        id: string;
        uiterste_bevestigingsdatum?: string | null;
        betaling_status?: string | null;
      }>
    ) => {
      const idSet = new Set(ids);
      const updatedMap = new Map((updatedRows || []).map((row) => [row.id, row]));
      const applyUpdate = <T extends Inschrijving>(item: T): T => {
        if (!idSet.has(item.id)) return item;
        const dbRow = updatedMap.get(item.id);
        return {
          ...item,
          toegewezen_reis: toegewezenReis,
          ...(toegewezenReis ? { wachtrij_reis: null } : {}),
          ...(dbRow
            ? {
                uiterste_bevestigingsdatum: dbRow.uiterste_bevestigingsdatum ?? item.uiterste_bevestigingsdatum,
                betaling_status: dbRow.betaling_status ?? item.betaling_status,
              }
            : {}),
        };
      };
      setInschrijvingen((prev) => prev.map(applyUpdate));
      setSelectedInschrijving((prev) => (prev ? applyUpdate(prev) : prev));
    },
    []
  );

  const handleWaitlistChange = useCallback((ids: string[], wachtrijReis: string | null) => {
    const idSet = new Set(ids);
    setInschrijvingen((prev) =>
      prev.map((item) =>
        idSet.has(item.id)
          ? {
              ...item,
              wachtrij_reis: wachtrijReis,
              ...(wachtrijReis ? { toegewezen_reis: null } : {}),
            }
          : item
      )
    );
    setSelectedInschrijving((prev) =>
      prev && idSet.has(prev.id)
        ? {
            ...prev,
            wachtrij_reis: wachtrijReis,
            ...(wachtrijReis ? { toegewezen_reis: null } : {}),
          }
        : prev
    );
  }, []);

  const handleColorChange = useCallback((ids: string[], kleur: 'groen' | 'oranje' | 'rood' | null) => {
    const idSet = new Set(ids);
    setInschrijvingen((prev) =>
      prev.map((item) => (idSet.has(item.id) ? { ...item, beoordeling_kleur: kleur } : item))
    );
    setSelectedInschrijving((prev) =>
      prev && idSet.has(prev.id) ? { ...prev, beoordeling_kleur: kleur } : prev
    );
  }, []);

  const handleNotesChange = useCallback((ids: string[], notities: string) => {
    const idSet = new Set(ids);
    setInschrijvingen((prev) =>
      prev.map((item) => (idSet.has(item.id) ? { ...item, notities } : item))
    );
    setSelectedInschrijving((prev) =>
      prev && idSet.has(prev.id) ? { ...prev, notities } : prev
    );
  }, []);

  const handleSignOut = async () => {
    clearSignedUrlCache(); // Clear cached URLs on logout
    await signOut();
    navigate('/admin/login');
  };

  const handleSelect = useCallback(async (inschrijving: Inschrijving) => {
    // Check if URLs are already signed (start with http) or just storage paths
    const hasSignedImageUrl = inschrijving.foto_url?.startsWith('http');
    const hasSignedVideoUrl = inschrijving.video_url?.startsWith('http');
    
    // Store original paths for error display
    setSelectedImagePath(inschrijving.foto_url);
    setSelectedVideoPath(inschrijving.video_url);
    // Reset load failed states
    setImageLoadFailed(false);
    setVideoLoadFailed(false);
    
    // If we already have signed URLs, use directly
    if (hasSignedImageUrl || hasSignedVideoUrl) {
      setSelectedInschrijving(inschrijving);
    } else {
      // Otherwise, generate signed URLs from storage paths
      setIsLoadingMedia(true);
      const inschrijvingWithMedia = await getInschrijvingWithMedia(inschrijving);
      // Check if signed URL generation failed (null) but path existed
      if (inschrijving.foto_url && !inschrijvingWithMedia.foto_url) {
        setImageLoadFailed(true);
      }
      if (inschrijving.video_url && !inschrijvingWithMedia.video_url) {
        setVideoLoadFailed(true);
      }
      setSelectedInschrijving(inschrijvingWithMedia);
      setIsLoadingMedia(false);
    }
    setIsMobileMenuOpen(false); // Close mobile menu when selecting
  }, []);

  const handleBackToList = () => {
    setSelectedInschrijving(null);
    setSelectedImagePath(null);
    setSelectedVideoPath(null);
    setImageLoadFailed(false);
    setVideoLoadFailed(false);
    setIsMobileMenuOpen(true);
  };

  const handleUpdate = async () => {
    // Refresh the list to get updated data (without media URLs)
    await fetchInschrijvingen();
    // If we have a selected item, refresh it with media URLs
    if (selectedInschrijving) {
      const updated = inschrijvingen.find(i => i.id === selectedInschrijving.id);
      if (updated) {
        // Update stored paths
        setSelectedImagePath(updated.foto_url);
        setSelectedVideoPath(updated.video_url);
        // Reset load failed states
        setImageLoadFailed(false);
        setVideoLoadFailed(false);
        // Check if we need to regenerate signed URLs
        const needsSignedUrls = updated.foto_url && !updated.foto_url.startsWith('http') ||
                               updated.video_url && !updated.video_url.startsWith('http');
        if (needsSignedUrls) {
          const updatedWithMedia = await getInschrijvingWithMedia(updated);
          // Check if signed URL generation failed (null) but path existed
          if (updated.foto_url && !updatedWithMedia.foto_url) {
            setImageLoadFailed(true);
          }
          if (updated.video_url && !updatedWithMedia.video_url) {
            setVideoLoadFailed(true);
          }
          setSelectedInschrijving(updatedWithMedia);
        } else {
          setSelectedInschrijving(updated);
        }
      }
    }
  };

  // Get initials from email
  const getInitials = (email: string) => {
    return email.substring(0, 2).toUpperCase();
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-mint/20 via-lavender/20 to-blush/20">
      {/* Top Navigation */}
      <header className="bg-white/80 backdrop-blur-md border-b border-gray-100 sticky top-0 z-50">
        <div className="max-w-[1920px] mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            {/* Logo & Mobile Menu Button */}
            <div className="flex items-center gap-3">
              <Button
                variant="ghost"
                size="icon"
                className="lg:hidden"
                onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
              >
                {isMobileMenuOpen ? (
                  <X className="h-5 w-5" />
                ) : (
                  <Menu className="h-5 w-5" />
                )}
              </Button>
              
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-gradient-to-br from-purple-accent to-purple-accent/70 rounded-xl flex items-center justify-center shadow-lg shadow-purple-accent/20">
                  <Shield className="h-5 w-5 text-white" />
                </div>
                <span className="font-bold text-charcoal text-lg hidden sm:block">Plot Twist Admin</span>
              </div>

              {/* View Toggle */}
              <div className="flex items-center gap-1 ml-2 sm:ml-4 bg-gray-100 rounded-xl p-1">
                <button
                  onClick={() => setActiveView('reizen')}
                  className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all ${
                    activeView === 'reizen'
                      ? 'bg-white text-charcoal shadow-sm'
                      : 'text-gray-soft hover:text-charcoal'
                  }`}
                >
                  <Calendar className="w-4 h-4" />
                  <span>Reizen Indelen</span>
                </button>
                <button
                  onClick={() => setActiveView('betalingen')}
                  className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all ${
                    activeView === 'betalingen'
                      ? 'bg-white text-charcoal shadow-sm'
                      : 'text-gray-soft hover:text-charcoal'
                  }`}
                >
                  <CreditCard className="w-4 h-4" />
                  <span>Betalingen</span>
                </button>
                <button
                  onClick={() => setActiveView('geannuleerd')}
                  className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all ${
                    activeView === 'geannuleerd'
                      ? 'bg-white text-red-700 shadow-sm'
                      : 'text-gray-soft hover:text-red-700'
                  }`}
                >
                  <UserX className="w-4 h-4" />
                  <span>Geannuleerd</span>
                  {cancelledCount > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full bg-red-100 text-red-700 text-[11px] font-bold leading-5">
                      {cancelledCount}
                    </span>
                  )}
                </button>
                <button
                  onClick={() => setActiveView('inschrijvingen')}
                  className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all ${
                    activeView === 'inschrijvingen'
                      ? 'bg-white text-charcoal shadow-sm'
                      : 'text-gray-soft hover:text-charcoal'
                  }`}
                >
                  <Users className="w-4 h-4" />
                  <span>Inschrijvingen</span>
                </button>
                <button
                  onClick={() => setActiveView('emails')}
                  className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all ${
                    activeView === 'emails'
                      ? 'bg-white text-charcoal shadow-sm'
                      : 'text-gray-soft hover:text-charcoal'
                  }`}
                >
                  <Mail className="w-4 h-4" />
                  <span className="hidden md:inline">Email Lijsten</span>
                </button>
                <button
                  onClick={() => setActiveView('planning')}
                  className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all ${
                    activeView === 'planning'
                      ? 'bg-white text-charcoal shadow-sm'
                      : 'text-gray-soft hover:text-charcoal'
                  }`}
                >
                  <ListTodo className="w-4 h-4" />
                  <span>Planning</span>
                </button>
              </div>
            </div>

            {/* Right side */}
            <div className="flex items-center gap-4">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleRefresh}
                disabled={isLoading || isLoadingEmails}
                className="hidden sm:flex items-center gap-2"
              >
                <RefreshCw className={`h-4 w-4 ${isLoading || isLoadingEmails ? 'animate-spin' : ''}`} />
                Vernieuwen
              </Button>
              
              <Separator orientation="vertical" className="h-8 hidden sm:block" />
              
              <div className="flex items-center gap-3">
                <div className="text-right hidden md:block">
                  <p className="text-sm font-medium text-charcoal">{user?.email}</p>
                  <p className="text-xs text-gray-soft">Administrator</p>
                </div>
                <Avatar className="h-10 w-10 border-2 border-purple-accent/20">
                  <AvatarFallback className="bg-gradient-to-br from-purple-accent to-purple-accent/70 text-white text-sm font-semibold">
                    {user?.email ? getInitials(user.email) : 'AD'}
                  </AvatarFallback>
                </Avatar>
                
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={handleSignOut}
                  className="text-gray-soft hover:text-red-500 hover:bg-red-50"
                >
                  <LogOut className="h-5 w-5" />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-[1920px] mx-auto">
        {activeView === 'inschrijvingen' ? (
          <div className="flex h-[calc(100vh-64px)]">
            {/* Sidebar - Inschrijving List */}
            <aside
              className={`
                fixed inset-y-0 left-0 z-40 w-full lg:w-80 lg:static lg:inset-auto
                transform transition-transform duration-300 ease-in-out
                ${isMobileMenuOpen || !selectedInschrijving ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
                bg-white lg:bg-transparent lg:border-r border-gray-100
                pt-16 lg:pt-0
              `}
            >
              <div className="h-full lg:bg-white/80 lg:backdrop-blur-sm">
                <InschrijvingList
                  inschrijvingen={inschrijvingen}
                  selectedId={selectedInschrijving?.id || null}
                  onSelect={handleSelect}
                  isLoading={isLoading}
                />
              </div>
            </aside>

            {/* Main Content Area */}
            <section
              className={`
                flex-1 overflow-hidden
                fixed inset-0 lg:static lg:inset-auto
                z-30 bg-white lg:bg-transparent
                transform transition-transform duration-300 ease-in-out
                ${selectedInschrijving ? 'translate-x-0' : 'translate-x-full lg:translate-x-0'}
                lg:block
              `}
            >
              {error ? (
                <div className="h-full flex items-center justify-center p-8">
                  <Alert variant="destructive" className="max-w-md">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription>{error}</AlertDescription>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={fetchInschrijvingen}
                      className="mt-4"
                    >
                      Opnieuw proberen
                    </Button>
                  </Alert>
                </div>
              ) : selectedInschrijving ? (
                <InschrijvingDetail
                  inschrijving={selectedInschrijving}
                  onBack={handleBackToList}
                  onUpdate={handleUpdate}
                  isLoadingMedia={isLoadingMedia}
                  imagePath={selectedImagePath}
                  videoPath={selectedVideoPath}
                  imageLoadFailed={imageLoadFailed}
                  videoLoadFailed={videoLoadFailed}
                />
              ) : (
                <div className="hidden lg:block h-full">
                  <EmptyState />
                </div>
              )}
            </section>
          </div>
        ) : activeView === 'reizen' ? (
          <div className="relative">
            <ReizenIndeling
              inschrijvingen={inschrijvingen}
              onOpenDetail={handleSelect}
              onAssignmentChange={handleAssignmentChange}
              onWaitlistChange={handleWaitlistChange}
              onColorChange={handleColorChange}
              onNotesChange={handleNotesChange}
            />

            {/* Slide-over paneel om het volledige inschrijfformulier te bekijken zonder het weekoverzicht te verlaten */}
            {selectedInschrijving && (
              <div
                className="fixed inset-0 z-50 bg-charcoal/50 backdrop-blur-xs flex justify-end"
                onClick={(e) => {
                  if (e.target === e.currentTarget) {
                    setSelectedInschrijving(null);
                  }
                }}
              >
                <div className="w-full max-w-3xl bg-white h-full shadow-2xl overflow-hidden flex flex-col animate-in slide-in-from-right duration-200">
                  <InschrijvingDetail
                    inschrijving={selectedInschrijving}
                    onBack={() => setSelectedInschrijving(null)}
                    onUpdate={handleUpdate}
                    isLoadingMedia={isLoadingMedia}
                    imagePath={selectedImagePath}
                    videoPath={selectedVideoPath}
                    imageLoadFailed={imageLoadFailed}
                    videoLoadFailed={videoLoadFailed}
                  />
                </div>
              </div>
            )}
          </div>
        ) : activeView === 'betalingen' ? (
          <div className="relative">
            <AdminBetalingen
              inschrijvingen={inschrijvingen}
              onOpenDetail={handleSelect}
              onRefresh={fetchInschrijvingen}
            />

            {selectedInschrijving && (
              <div
                className="fixed inset-0 z-50 bg-charcoal/50 backdrop-blur-xs flex justify-end"
                onClick={(e) => {
                  if (e.target === e.currentTarget) {
                    setSelectedInschrijving(null);
                  }
                }}
              >
                <div className="w-full max-w-3xl bg-white h-full shadow-2xl overflow-hidden flex flex-col animate-in slide-in-from-right duration-200">
                  <InschrijvingDetail
                    inschrijving={selectedInschrijving}
                    onBack={() => setSelectedInschrijving(null)}
                    onUpdate={handleUpdate}
                    isLoadingMedia={isLoadingMedia}
                    imagePath={selectedImagePath}
                    videoPath={selectedVideoPath}
                    imageLoadFailed={imageLoadFailed}
                    videoLoadFailed={videoLoadFailed}
                  />
                </div>
              </div>
            )}
          </div>
        ) : activeView === 'geannuleerd' ? (
          <div className="relative">
            <AdminGeannuleerd
              inschrijvingen={inschrijvingen}
              onOpenDetail={handleSelect}
              onRefresh={fetchInschrijvingen}
            />

            {selectedInschrijving && (
              <div
                className="fixed inset-0 z-50 bg-charcoal/50 backdrop-blur-xs flex justify-end"
                onClick={(e) => {
                  if (e.target === e.currentTarget) {
                    setSelectedInschrijving(null);
                  }
                }}
              >
                <div className="w-full max-w-3xl bg-white h-full shadow-2xl overflow-hidden flex flex-col animate-in slide-in-from-right duration-200">
                  <InschrijvingDetail
                    inschrijving={selectedInschrijving}
                    onBack={() => setSelectedInschrijving(null)}
                    onUpdate={handleUpdate}
                    isLoadingMedia={isLoadingMedia}
                    imagePath={selectedImagePath}
                    videoPath={selectedVideoPath}
                    imageLoadFailed={imageLoadFailed}
                    videoLoadFailed={videoLoadFailed}
                  />
                </div>
              </div>
            )}
          </div>
        ) : activeView === 'planning' ? (
          <AdminPlanning />
        ) : (
          <div className="h-[calc(100vh-64px)]">
            <EmailList
              inschrijvingEmails={inschrijvingen
                .filter(i => i.email && i.email.trim().length > 0)
                .map(i => ({ email: i.email, created_at: i.created_at }))}
              nieuwsbriefEmails={nieuwsbriefEmails}
              isLoading={isLoadingEmails || isLoading}
            />
          </div>
        )}
      </main>
    </div>
  );
}
