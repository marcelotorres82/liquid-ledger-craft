const AUTO_REDIRECT_GUARD = 'login-auto-redirect-ts';

const OAUTH_ERROR_MESSAGES = {
    google_not_configured: 'Login com Google ainda não configurado no servidor (defina GOOGLE_CLIENT_ID na Vercel).',
    google_cancelled: 'Autenticação com Google cancelada.',
    invalid_state: 'Sessão de autenticação expirada. Tente novamente.',
    google_token_exchange_failed: 'Não foi possível validar o código de acesso com o Google.',
    google_unverified_email: 'Sua conta Google precisa ter um e-mail verificado.',
    unauthorized_email: 'Este e-mail Google não está autorizado a acessar o aplicativo.',
    google_internal_error: 'Erro interno ao autenticar com o Google. Tente novamente.',
};

// Usar a nova API configurada
document.getElementById('loginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    
    const login = document.getElementById('login').value.trim();
    const senha = document.getElementById('senha').value;
    const btnLogin = document.getElementById('btnLogin');
    
    btnLogin.textContent = 'Entrando...';
    btnLogin.disabled = true;
    
    try {
        const data = await window.appAPI.login(login, senha);
        
        if (data.success) {
            window.AppUtils.showAlert('Login realizado! Redirecionando...', 'success');
            sessionStorage.setItem(AUTO_REDIRECT_GUARD, String(Date.now()));
            setTimeout(() => {
                window.location.replace('app/');
            }, 600);
        } else {
            window.AppUtils.showAlert(data.message || 'Falha no login', 'error');
            btnLogin.textContent = 'Entrar';
            btnLogin.disabled = false;
        }
    } catch (error) {
        window.AppUtils.showAlert(`Erro ao conectar: ${error.message}`, 'error');
        btnLogin.textContent = 'Entrar';
        btnLogin.disabled = false;
    }
});

let googleConfigCache = null;

async function fetchGoogleConfig() {
    if (googleConfigCache) return googleConfigCache;
    try {
        googleConfigCache = await window.appAPI.getGoogleConfig();
        return googleConfigCache;
    } catch (_error) {
        return { enabled: false, mode: 'disabled', clientId: null };
    }
}

function loadGoogleGisScript() {
    return new Promise((resolve, reject) => {
        if (window.google?.accounts?.id) {
            resolve(window.google);
            return;
        }
        const existing = document.querySelector('script[data-google-gis]');
        if (existing) {
            existing.addEventListener('load', () => resolve(window.google));
            existing.addEventListener('error', () => reject(new Error('Falha ao carregar Google Identity Services')));
            return;
        }
        const script = document.createElement('script');
        script.src = 'https://accounts.google.com/gsi/client';
        script.async = true;
        script.defer = true;
        script.dataset.googleGis = 'true';
        script.onload = () => resolve(window.google);
        script.onerror = () => reject(new Error('Falha ao carregar Google Identity Services'));
        document.head.appendChild(script);
    });
}

async function handleGoogleCredentialResponse(response) {
    const btnGoogle = document.getElementById('btnGoogleLogin');
    if (btnGoogle) {
        btnGoogle.disabled = true;
        btnGoogle.querySelector('span').textContent = 'Validando conta Google...';
    }
    try {
        const data = await window.appAPI.loginWithGoogle(response.credential);
        if (data.success) {
            window.AppUtils.showAlert('Autenticado com Google! Redirecionando...', 'success');
            sessionStorage.setItem(AUTO_REDIRECT_GUARD, String(Date.now()));
            setTimeout(() => {
                window.location.replace('app/');
            }, 500);
            return;
        }
        window.AppUtils.showAlert(data.message || 'Falha ao entrar com Google', 'error');
    } catch (error) {
        window.AppUtils.showAlert(error.message || 'Falha ao validar login Google', 'error');
    } finally {
        if (btnGoogle) {
            btnGoogle.disabled = false;
            btnGoogle.querySelector('span').textContent = 'Continuar com Google';
        }
    }
}

document.getElementById('btnGoogleLogin')?.addEventListener('click', async () => {
    const btnGoogle = document.getElementById('btnGoogleLogin');
    const labelSpan = btnGoogle?.querySelector('span');
    if (btnGoogle) btnGoogle.disabled = true;
    if (labelSpan) labelSpan.textContent = 'Conectando ao Google...';

    try {
        const config = await fetchGoogleConfig();
        if (!config?.enabled || !config.clientId) {
            showAlert(OAUTH_ERROR_MESSAGES.google_not_configured, 'error');
            window.AppUtils.showAlert(OAUTH_ERROR_MESSAGES.google_not_configured, 'error');
            return;
        }

        if (config.mode === 'redirect') {
            window.location.assign('/api/auth?action=google');
            return;
        }

        // Modo Google Identity Services (quando apenas GOOGLE_CLIENT_ID está definido)
        await loadGoogleGisScript();
        window.google.accounts.id.initialize({
            client_id: config.clientId,
            callback: handleGoogleCredentialResponse,
            ux_mode: 'popup',
        });
        window.google.accounts.id.prompt((notification) => {
            if (notification.isNotDisplayed() || notification.isSkippedMoment()) {
                const slot = document.getElementById('googleGisButton');
                if (slot) {
                    slot.style.display = 'flex';
                    window.google.accounts.id.renderButton(slot, {
                        theme: document.documentElement.getAttribute('data-theme') === 'dark' ? 'filled_black' : 'outline',
                        size: 'large',
                        shape: 'pill',
                        text: 'continue_with',
                        locale: 'pt-BR',
                    });
                }
            }
        });
    } catch (error) {
        window.AppUtils.showAlert(error.message || 'Erro ao iniciar login com Google', 'error');
    } finally {
        if (btnGoogle) btnGoogle.disabled = false;
        if (labelSpan) labelSpan.textContent = 'Continuar com Google';
    }
});

async function hasServerSession() {
    try {
        const data = await window.appAPI.request('/api/auth', {
            method: 'POST',
            body: JSON.stringify({ action: 'check' })
        });

        if (data?.success && data.user) {
            localStorage.setItem('app_user', JSON.stringify(data.user));
            return true;
        }
    } catch (_error) {
        // Sem sessão ativa no servidor.
    }

    return false;
}

// Verificar se usuário já está logado ou se retornou com erro de OAuth
window.addEventListener('load', async () => {
    const params = new URLSearchParams(window.location.search);
    const authError = params.get('auth_error');
    if (authError) {
        const friendlyMessage = OAUTH_ERROR_MESSAGES[authError] || 'Não foi possível concluir o login com Google.';
        showAlert(friendlyMessage, 'error');
        window.AppUtils.showAlert(friendlyMessage, 'error');
        window.history.replaceState({}, document.title, window.location.pathname);
    }

    const lastAutoRedirect = Number(sessionStorage.getItem(AUTO_REDIRECT_GUARD) || 0);
    const stillCoolingDown = Date.now() - lastAutoRedirect < 3000;
    if (stillCoolingDown) {
        return;
    }

    if (await hasServerSession()) {
        sessionStorage.setItem(AUTO_REDIRECT_GUARD, String(Date.now()));
        window.location.replace('app/');
        return;
    }

    sessionStorage.removeItem(AUTO_REDIRECT_GUARD);

    // Evita loop com estado legado sem cookie válido.
    localStorage.removeItem('app_token');
    localStorage.removeItem('app_user');
});

// Função legada para compatibilidade
function showAlert(message, type) {
    const alert = document.getElementById('alert');
    if (alert) {
        alert.textContent = message;
        alert.className = `alert ${type}`;
        alert.style.display = 'block';
        setTimeout(() => {
            alert.style.display = 'none';
        }, 6000);
    }
}

async function checkAuth() {
    const user = localStorage.getItem('user');
    
    if (!user && !window.location.pathname.includes('index.html') && window.location.pathname !== '/') {
        window.location.href = 'index.html';
        return false;
    }
    
    return true;
}

function logout() {
    if (confirm('Deseja realmente sair?')) {
        localStorage.removeItem('user');
        window.location.href = 'index.html';
    }
}

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js')
            .then(() => console.log('Service Worker registrado'))
            .catch(err => console.log('Erro ao registrar Service Worker:', err));
    });
}
