'use client';

import { useState } from 'react';
import Link from 'next/link';
import ThemeToggle from './ThemeToggle';

const ITEM_CLASS = 'px-3 py-3 rounded-md text-white/80 hover:text-white hover:bg-white/10 transition-colors text-[15px]';

const NESTED_ITEM_CLASS = 'px-6 py-2.5 rounded-md text-white/70 hover:text-white hover:bg-white/10 transition-colors text-[14px]';

/** Mobile navigation hamburger menu. */
export default function MobileNav() {
  const [open, setOpen] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [baselinesOpen, setBaselinesOpen] = useState(false);
  const [oibOpen, setOibOpen] = useState(false);
  const [msBaselinesOpen, setMsBaselinesOpen] = useState(false);

  const closeMenu = () => setOpen(false);

  const chevron = (expanded: boolean) => (
    <svg className={`w-4 h-4 transition-transform ${expanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
    </svg>
  );

  return (
    <div className="lg:hidden">
      {/* Hamburger button */}
      <button
        onClick={() => setOpen(!open)}
        className="w-10 h-10 flex items-center justify-center rounded-md text-white/80 hover:text-white hover:bg-white/10 transition-colors"
        aria-label={open ? 'Close navigation menu' : 'Open navigation menu'}
        aria-expanded={open}
      >
        {open ? (
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        ) : (
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        )}
      </button>

      {/* Dropdown menu */}
      {open && (
        <div className="absolute top-14 left-0 right-0 bg-[#1b1b1f] border-t border-white/10 shadow-lg z-50">
          <nav className="flex flex-col py-2 px-4">
            <button type="button" onClick={() => setBrowseOpen(!browseOpen)} className={`${ITEM_CLASS} flex items-center justify-between w-full`} aria-expanded={browseOpen}>
              Browse
              {chevron(browseOpen)}
            </button>
            {browseOpen && (
              <div className="flex flex-col">
                <Link href="/" prefetch={false} onClick={closeMenu} className={NESTED_ITEM_CLASS}>Settings Catalog</Link>
                <Link href="/windows-update/" onClick={closeMenu} className={NESTED_ITEM_CLASS} prefetch={false}>Windows Update</Link>
                <Link href="/compliance/" onClick={closeMenu} className={NESTED_ITEM_CLASS} prefetch={false}>Classic Compliance</Link>
              </div>
            )}

            <button type="button" onClick={() => setBaselinesOpen(!baselinesOpen)} className={`${ITEM_CLASS} flex items-center justify-between w-full`} aria-expanded={baselinesOpen}>
              Baselines
              {chevron(baselinesOpen)}
            </button>
            {baselinesOpen && (
              <div className="flex flex-col">
                <button type="button" onClick={() => setOibOpen(!oibOpen)} className={`${NESTED_ITEM_CLASS} flex items-center justify-between w-full`} aria-expanded={oibOpen}>
                  OIB
                  {chevron(oibOpen)}
                </button>
                {oibOpen && (
                  <div className="flex flex-col">
                    <Link href="/baseline/" onClick={closeMenu} className={`${NESTED_ITEM_CLASS} pl-9`} prefetch={false}>Lookup</Link>
                    <Link href="/baseline/changelog/" onClick={closeMenu} className={`${NESTED_ITEM_CLASS} pl-9`} prefetch={false}>Changelog</Link>
                  </div>
                )}

                <button type="button" onClick={() => setMsBaselinesOpen(!msBaselinesOpen)} className={`${NESTED_ITEM_CLASS} flex items-center justify-between w-full`} aria-expanded={msBaselinesOpen}>
                  Microsoft Security Baselines
                  {chevron(msBaselinesOpen)}
                </button>
                {msBaselinesOpen && (
                  <div className="flex flex-col">
                    <Link href="/baselines/" onClick={closeMenu} className={`${NESTED_ITEM_CLASS} pl-9`} prefetch={false}>Lookup</Link>
                    <Link href="/baselines/changelog/" onClick={closeMenu} className={`${NESTED_ITEM_CLASS} pl-9`} prefetch={false}>Changelog</Link>
                  </div>
                )}
              </div>
            )}

            <Link href="/policy-packs/" onClick={closeMenu} className={ITEM_CLASS} prefetch={false}>Policy Packs <span className="ml-1 inline-flex rounded bg-[#60cdff] px-1.5 py-0.5 text-[10px] font-bold uppercase leading-none text-[#102a38]">New</span></Link>
            <Link href="/changelog/" onClick={closeMenu} className={ITEM_CLASS} prefetch={false}>Changelog</Link>
            <Link href="/mcp/" onClick={closeMenu} className={ITEM_CLASS} prefetch={false}>MCP</Link>
            <Link href="/about/" prefetch={false} onClick={closeMenu} className={ITEM_CLASS}>About</Link>
            <a
              href="https://github.com/Lewis-Barry/IntuneSettingsCatalogViewer"
              target="_blank"
              rel="noopener noreferrer"
              className={`${ITEM_CLASS} flex items-center gap-2`}
              onClick={() => setOpen(false)}
            >
              <svg className="w-5 h-5" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
              </svg>
              GitHub
            </a>
            <ThemeToggle showLabel className={`${ITEM_CLASS} flex items-center gap-2 w-full text-left`} />
          </nav>
        </div>
      )}
    </div>
  );
}
