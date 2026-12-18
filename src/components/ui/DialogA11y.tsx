import { useEffect, useRef } from 'react';

interface DialogA11yProps {
  onClose: () => void;
}

/**
 * Comportamento de acessibilidade dos modais customizados (role/aria/Esc/foco).
 *
 * Os 3 modais da folha usam o kit Radix (`ui/dialog`), que já garante tudo isso;
 * este componente cobre os 11 modais próprios de `src/modals/` sem reescrevê-los:
 *  - Esc fecha apenas o diálogo do topo;
 *  - Tab fica preso dentro do diálogo;
 *  - o foco vai para o primeiro elemento focável ao abrir e volta ao gatilho ao fechar.
 *
 * O `<span hidden>` é só um marcador de DOM: permite localizar o overlay do
 * diálogo que contém este componente (nada é renderizado visualmente).
 */
export function DialogA11y({ onClose }: DialogA11yProps) {
  const markerRef = useRef<HTMLSpanElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const root = markerRef.current?.closest('[role="dialog"][aria-modal="true"]') ?? null;
    if (!root) return;

    // Só o diálogo do topo (último no DOM) responde a Esc/Tab — modais empilhados.
    const isTop = () => {
      const all = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
      return all[all.length - 1] === root;
    };

    const prev = document.activeElement as HTMLElement | null;

    const focusables = (): HTMLElement[] => {
      const candidates: HTMLElement[] = [];
      const nodes = root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      for (let i = 0; i < nodes.length; i++) {
        candidates.push(nodes[i]);
      }
      return candidates.filter((el) => el.offsetParent !== null);
    };

    focusables()[0]?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTop()) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && (active === first || !root.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !root.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (prev && prev.isConnected) prev.focus();
    };
  }, []);

  return <span ref={markerRef} hidden />;
}
