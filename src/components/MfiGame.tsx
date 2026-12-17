import { Button, Container } from '../ui'
import { EnlargeableImage } from '../ui/ImageLightbox'
import { useI18n } from '../i18n'
import { useSupportStore } from '../support/supportStore'
import './MfiGame.scss'

/** Where the game is played. Its own site, so the game's saves and settings stay with it. */
export const GAME_URL = 'https://mfi.kivalens.org/'
/** The game's own privacy page. The game is a separate product: what it keeps and sends is described there. */
export const GAME_PRIVACY_URL = 'https://mfi.kivalens.org/privacy'

/**
 * The MFI Game page: what MFI Builder is, and the way into it. A lender who has
 * only ever chosen loans sees what running the institution behind them involves,
 * and starts in one click.
 */
export default function MfiGame() {
  const { t, tx } = useI18n()
  return (
    <Container className="py-3 kl-mfi-game">
      <h1>{t('mfi_game_title')}</h1>
      <p className="kl-mfi-game-lead">{t('mfi_game_lead')}</p>
      <div className="kl-mfi-game-start">
        <Button variant="success" size="lg" href={GAME_URL} data-aikl="game-start">
          {t('mfi_game_start')}
        </Button>
        <span className="text-muted">{t('mfi_game_free')}</span>
      </div>

      <div className="kl-mfi-game-shots">
        <EnlargeableImage
          src="/images/mfi-game/district.jpg?v=53cb3fe7"
          alt={t('mfi_game_shot_district')}
          caption={t('mfi_game_shot_district')}
          width={1440}
          height={960}
        />
        <EnlargeableImage
          src="/images/mfi-game/branch.jpg?v=a4249abd"
          alt={t('mfi_game_shot_branch')}
          caption={t('mfi_game_shot_branch')}
          width={1440}
          height={960}
        />
      </div>

      <h3>{t('mfi_game_what_you_do')}</h3>
      <ul>
        <li>{t('mfi_game_do_open')}</li>
        <li>{t('mfi_game_do_lend')}</li>
        <li>{t('mfi_game_do_field')}</li>
        <li>{t('mfi_game_do_grow')}</li>
      </ul>

      <h3>{t('mfi_game_why')}</h3>
      <p>{t('mfi_game_why_body')}</p>
      <p>{t('mfi_game_fiction')}</p>

      <h3>{t('mfi_game_how_to_play')}</h3>
      <p>{t('mfi_game_how_to_play_body')}</p>
      <p>
        {tx('mfi_game_in_progress', {
          feedback: (
            <button type="button" className="kl-link-button" onClick={() => useSupportStore.getState().openFeedback()}>
              {t('send_feedback')}
            </button>
          ),
        })}
      </p>
      <p className="text-muted small">
        {tx('mfi_game_privacy_note', { privacy: <a href={GAME_PRIVACY_URL}>{t('mfi_game_privacy_page')}</a> })}
      </p>

      <div className="kl-mfi-game-start">
        <Button variant="success" href={GAME_URL}>
          {t('mfi_game_start')}
        </Button>
      </div>
    </Container>
  )
}
