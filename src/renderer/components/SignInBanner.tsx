import { useStore } from '../store';

/** #1163 — shown while an agent's sign-in request is being served: who asks and for which site, so the human knows what he approves in
 *  1Password. Same place as the memory banner, so the native Browser view never covers it. */
export function SignInBanner() {
  const notice = useStore((s) => s.signInNotice);
  if (!notice) return null;
  return (
    <div className="memory-banner info sign-in-banner" role="status" aria-live="assertive" data-sign-in={notice.site} data-sign-in-ws={notice.wsId}>
      <span className="memory-banner-ico" aria-hidden="true">🔑</span>
      <span className="memory-banner-text">
        <span className="memory-banner-title">
          <strong>Connexion demandée</strong>
          {` — « ${notice.wsName} » veut se connecter à ${notice.site}`}
        </span>
        <span className="memory-banner-sub">Approuvez dans 1Password pour remplir la page ; refusez sinon. L’agent ne voit jamais le mot de passe.</span>
      </span>
    </div>
  );
}
