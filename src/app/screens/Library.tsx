export function Library() {
  return (
    <>
      <header class="screen-header">
        <h1>Library</h1>
      </header>
      <section class="empty-state" aria-labelledby="empty-title">
        <img src="icons/icon.svg" alt="" width="88" height="88" class="empty-icon" />
        <h2 id="empty-title">Your library is empty</h2>
        <p>Adding EPUB and PDF books arrives in the next update.</p>
        <p class="muted">Every book you add stays on this device, and you can read it with no connection.</p>
      </section>
    </>
  );
}
