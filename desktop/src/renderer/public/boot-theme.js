// Paint the launch mark before the renderer and its theme provider load.
try {
    const accent = JSON.parse(localStorage.getItem('devscope-settings') || '{}').accentColor?.primary
    if (/^#[\da-f]{6}$/i.test(accent)) document.documentElement.style.setProperty('--boot-accent', accent)
} catch { /* A fresh or storage-restricted window uses the default accent. */ }
