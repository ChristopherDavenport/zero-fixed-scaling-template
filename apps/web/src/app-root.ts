import { LitElement, html, css } from 'lit'
import { customElement, state } from 'lit/decorators.js'
import type { Note } from '@scaling-setup/shared'
import { api } from './api.js'

type SessionUser = { id: string; email: string; name: string }

@customElement('app-root')
export class AppRoot extends LitElement {
  static override styles = css`
    :host {
      display: block;
      max-width: 640px;
      margin: 2rem auto;
      padding: 1rem;
    }
    h1 { margin-top: 0; }
    form { display: flex; flex-direction: column; gap: 0.5rem; margin: 1rem 0; }
    input, textarea, button { font: inherit; padding: 0.5rem; }
    .note { border: 1px solid #8884; border-radius: 4px; padding: 0.75rem; margin: 0.5rem 0; }
    .note header { display: flex; justify-content: space-between; align-items: baseline; }
    .error { color: tomato; }
    .row { display: flex; gap: 0.5rem; }
    .row > * { flex: 1; }
  `

  @state() private user: SessionUser | null = null
  @state() private notes: Note[] = []
  @state() private error: string | null = null
  @state() private loading = true

  override async connectedCallback(): Promise<void> {
    super.connectedCallback()
    await this.refreshSession()
    this.loading = false
  }

  private async refreshSession(): Promise<void> {
    const session = await api.session().catch(() => null)
    this.user = session?.user ?? null
    if (this.user) await this.refreshNotes()
  }

  private async refreshNotes(): Promise<void> {
    try {
      this.notes = await api.listNotes()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  private async onAuth(e: SubmitEvent, mode: 'sign-in' | 'sign-up'): Promise<void> {
    e.preventDefault()
    this.error = null
    const form = new FormData(e.target as HTMLFormElement)
    const email = String(form.get('email') ?? '')
    const password = String(form.get('password') ?? '')
    const name = String(form.get('name') ?? email)
    try {
      const res = mode === 'sign-up'
        ? await api.signUp(email, password, name)
        : await api.signIn(email, password)
      this.user = res.user
      await this.refreshNotes()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  private async onSignOut(): Promise<void> {
    await api.signOut()
    this.user = null
    this.notes = []
  }

  private async onCreateNote(e: SubmitEvent): Promise<void> {
    e.preventDefault()
    const form = e.target as HTMLFormElement
    const data = new FormData(form)
    try {
      const note = await api.createNote({
        title: String(data.get('title') ?? ''),
        body: String(data.get('body') ?? ''),
      })
      this.notes = [note, ...this.notes]
      form.reset()
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
  }

  private async onDeleteNote(id: string): Promise<void> {
    if (await api.deleteNote(id)) {
      this.notes = this.notes.filter((n) => n.id !== id)
    }
  }

  override render() {
    if (this.loading) return html`<p>loading…</p>`

    return html`
      <h1>scaling-setup</h1>
      ${this.error ? html`<p class="error">${this.error}</p>` : ''}
      ${this.user ? this.renderApp() : this.renderAuth()}
    `
  }

  private renderAuth() {
    return html`
      <p>Sign in or create an account to start taking notes.</p>
      <div class="row">
        <form @submit=${(e: SubmitEvent) => this.onAuth(e, 'sign-in')}>
          <strong>Sign in</strong>
          <input name="email" type="email" placeholder="email" required />
          <input name="password" type="password" placeholder="password" required minlength="8" />
          <button type="submit">Sign in</button>
        </form>
        <form @submit=${(e: SubmitEvent) => this.onAuth(e, 'sign-up')}>
          <strong>Sign up</strong>
          <input name="name" type="text" placeholder="name" required />
          <input name="email" type="email" placeholder="email" required />
          <input name="password" type="password" placeholder="password" required minlength="8" />
          <button type="submit">Create account</button>
        </form>
      </div>
    `
  }

  private renderApp() {
    return html`
      <p>
        signed in as <strong>${this.user?.email}</strong>
        <button @click=${this.onSignOut}>sign out</button>
      </p>
      <form @submit=${this.onCreateNote}>
        <input name="title" placeholder="title" required />
        <textarea name="body" placeholder="body" required rows="3"></textarea>
        <button type="submit">add note</button>
      </form>
      ${this.notes.length === 0 ? html`<p>no notes yet</p>` : ''}
      ${this.notes.map(
        (n) => html`
          <article class="note">
            <header>
              <strong>${n.title}</strong>
              <button @click=${() => this.onDeleteNote(n.id)}>delete</button>
            </header>
            <p>${n.body}</p>
          </article>
        `,
      )}
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'app-root': AppRoot
  }
}
