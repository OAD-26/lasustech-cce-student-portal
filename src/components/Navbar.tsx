import { GraduationCap, Menu, X } from 'lucide-react';
import { useState } from 'react';
import type { AuthUser, PortalRoute } from '../types/portal.ts';

interface NavbarProps {
  currentRoute: PortalRoute;
  onNavigate: (route: PortalRoute, sectionId?: string) => void;
  user: AuthUser | null;
}

export function Navbar({ currentRoute, onNavigate, user }: NavbarProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [crestError, setCrestError] = useState(false);

  const handleNav = (route: PortalRoute, sectionId?: string) => {
    setMobileOpen(false);
    onNavigate(route, sectionId);
  };

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
        {/* Zone 1: Single-line Brand Wordmark */}
        <button
          type="button"
          onClick={() => handleNav('home')}
          className="flex shrink-0 items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B1F3A] rounded-lg"
        >
          {!crestError ? (
            <img
              src="/src/assets/images/portal_emblem_crest_1795948311153.jpg"
              alt="LASUSTECH CCE Crest"
              referrerPolicy="no-referrer"
              onError={() => setCrestError(true)}
              className="h-8 w-8 rounded-md object-contain"
            />
          ) : (
            <span className="flex h-8 w-8 items-center justify-center rounded-md bg-[#0B1F3A] text-[#D9B44A]">
              <GraduationCap className="h-5 w-5" />
            </span>
          )}
          <span className="font-display text-lg font-bold tracking-tight text-[#0B1F3A] whitespace-nowrap shrink-0">
            LASUSTECH CCE
          </span>
        </button>

        {/* Zone 2: Concise single-line navigation links */}
        <nav
          aria-label="Primary navigation"
          className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600"
        >
          <button
            type="button"
            onClick={() => handleNav('home', 'about')}
            className="whitespace-nowrap shrink-0 py-1 hover:text-[#0B1F3A] hover:underline underline-offset-4 transition-colors"
          >
            About
          </button>
          <button
            type="button"
            onClick={() => handleNav('home', 'announcements')}
            className="whitespace-nowrap shrink-0 py-1 hover:text-[#0B1F3A] hover:underline underline-offset-4 transition-colors"
          >
            Announcements
          </button>
          <button
            type="button"
            onClick={() => handleNav('home', 'support')}
            className="whitespace-nowrap shrink-0 py-1 hover:text-[#0B1F3A] hover:underline underline-offset-4 transition-colors"
          >
            Support
          </button>
          <button
            type="button"
            onClick={() => handleNav(user?.role === 'student' ? 'student-dashboard' : 'student-login')}
            className={`whitespace-nowrap shrink-0 py-1 hover:text-[#0B1F3A] hover:underline underline-offset-4 transition-colors ${
              currentRoute === 'student-login' || currentRoute === 'student-dashboard'
                ? 'font-semibold text-[#0B1F3A]'
                : ''
            }`}
          >
            {user?.role === 'student' ? 'Student Dashboard' : 'Student Login'}
          </button>
          <button
            type="button"
            onClick={() => handleNav(user?.role === 'admin' ? 'admin-dashboard' : 'admin-login')}
            className={`whitespace-nowrap shrink-0 py-1 hover:text-[#0B1F3A] hover:underline underline-offset-4 transition-colors ${
              currentRoute === 'admin-login' || currentRoute === 'admin-dashboard'
                ? 'font-semibold text-[#0B1F3A]'
                : ''
            }`}
          >
            {user?.role === 'admin' ? 'Admin Console' : 'Admin'}
          </button>
        </nav>

        {/* Zone 3: Single Primary Action */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => handleNav('student-activate')}
            className="hidden sm:inline-flex items-center justify-center rounded-lg bg-[#0B1F3A] px-4 py-2 text-sm font-semibold text-white hover:bg-[#132E53] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C59B27]"
          >
            Activate Account
          </button>

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 md:hidden"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileOpen && (
        <div className="border-t border-slate-200 bg-white px-4 py-4 md:hidden">
          <div className="flex flex-col gap-1">
            <button
              type="button"
              onClick={() => handleNav('home', 'about')}
              className="flex h-11 items-center rounded-lg px-3 text-left text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              About Department
            </button>
            <button
              type="button"
              onClick={() => handleNav('home', 'announcements')}
              className="flex h-11 items-center rounded-lg px-3 text-left text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Public Announcements
            </button>
            <button
              type="button"
              onClick={() => handleNav('home', 'support')}
              className="flex h-11 items-center rounded-lg px-3 text-left text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Student Support
            </button>
            <button
              type="button"
              onClick={() => handleNav(user?.role === 'student' ? 'student-dashboard' : 'student-login')}
              className="flex h-11 items-center rounded-lg px-3 text-left text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              {user?.role === 'student' ? 'Student Dashboard' : 'Student Login'}
            </button>
            <button
              type="button"
              onClick={() => handleNav(user?.role === 'admin' ? 'admin-dashboard' : 'admin-login')}
              className="flex h-11 items-center rounded-lg px-3 text-left text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              {user?.role === 'admin' ? 'Admin Console' : 'Administrator Login'}
            </button>
            <button
              type="button"
              onClick={() => handleNav('setup')}
              className="flex h-11 items-center rounded-lg px-3 text-left text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Database Setup
            </button>
            <button
              type="button"
              onClick={() => handleNav('student-activate')}
              className="mt-2 flex h-11 items-center justify-center rounded-lg bg-[#0B1F3A] px-4 text-sm font-semibold text-white hover:bg-[#132E53]"
            >
              Activate Account
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
