import React, { useMemo, useState } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { VIEW_PATH, type ActiveView } from '../../routes';
import type { NavSection } from './navSections';

interface CommandPaletteProps {
  onClose: () => void;
  sections: NavSection[];
  activeView: ActiveView;
}

/** Jump to any page from the keyboard. Mounted only while open, so every opening starts empty. */
export const CommandPalette: React.FC<CommandPaletteProps> = ({ onClose, sections, activeView }) => {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const navigate = useNavigate();

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sections.flatMap((section) =>
      section.items
        .filter((item) => !q || item.label.toLowerCase().includes(q) || section.title.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q))
        .map((item) => ({ ...item, section: section.title }))
    );
  }, [query, sections]);

  const go = (view: ActiveView) => {
    onClose();
    navigate(VIEW_PATH[view]);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIndex((i) => (results.length ? (i + 1) % results.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndex((i) => (results.length ? (i - 1 + results.length) % results.length : 0));
    } else if (e.key === 'Enter' && results[index]) {
      e.preventDefault();
      go(results[index].id);
    }
  };

  return createPortal(
    <div className="nk-cmdk" role="presentation" onMouseDown={onClose}>
      <div
        className="nk-cmdk__panel"
        role="dialog"
        aria-modal="true"
        aria-label="Go to page"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="nk-cmdk__search">
          <Search size={18} strokeWidth={1.75} aria-hidden="true" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            placeholder="Go to a page"
            aria-label="Search pages"
            aria-controls="nk-cmdk-list"
            aria-activedescendant={results[index] ? `nk-cmdk-${results[index].id}` : undefined}
            role="combobox"
            aria-expanded="true"
          />
          <kbd>Esc</kbd>
        </div>
        <ul className="nk-cmdk__list" id="nk-cmdk-list" role="listbox" aria-label="Pages">
          {results.length === 0 && <li className="nk-cmdk__empty">No page matches "{query}"</li>}
          {results.map((item, i) => {
            const header = i === 0 || results[i - 1].section !== item.section ? item.section : null;
            const Icon = item.icon;
            return (
              <React.Fragment key={item.id}>
                {header && (
                  <li className="nk-cmdk__group" role="presentation">
                    {header}
                  </li>
                )}
                <li
                  id={`nk-cmdk-${item.id}`}
                  role="option"
                  aria-selected={i === index}
                  className={`nk-cmdk__item${i === index ? ' nk-cmdk__item--active' : ''}`}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => go(item.id)}
                >
                  <Icon size={18} strokeWidth={1.75} />
                  <span className="nk-cmdk__label">{item.label}</span>
                  <span className="nk-cmdk__hint">{item.id === activeView ? 'Current page' : item.hint}</span>
                  {i === index && <CornerDownLeft size={14} strokeWidth={1.75} aria-hidden="true" />}
                </li>
              </React.Fragment>
            );
          })}
        </ul>
        <div className="nk-cmdk__foot">
          <span><kbd>Up</kbd><kbd>Down</kbd> to move</span>
          <span><kbd>Enter</kbd> to open</span>
        </div>
      </div>
    </div>,
    document.body
  );
};
