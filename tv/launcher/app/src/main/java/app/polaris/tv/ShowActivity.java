package app.polaris.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;

import java.util.Objects;

/**
 * What somebody sent this TV, full screen: the Polaris page that draws it, in a WebView that can go nowhere else.
 * The page holds its own short-lived proof; this TV's key is never given to it. Back is offered to the page (a game's
 * menu); unused, or held, it returns to Home and tells the Polaris the show is over.
 */
public final class ShowActivity extends Activity {

    static final String EXTRA_ID = "id";
    static final String EXTRA_URL = "url";
    /** The link the show came in on; its end is told over the same one. */
    static final String EXTRA_SLOT = "slot";
    private static final String CLOSE_SCHEME = "polaris-tv";
    private static final int END_TRIES = 3;
    private static final long END_RETRY_MS = 5_000;

    /** Shows on this TV's screen (from onCreate to onDestroy). */
    private static int open;

    static boolean showing() {
        return open > 0;
    }

    private WebView web;
    private String id;
    private String slot;
    /** Whether it has had the screen: a stop before that is the screen still waking, not somebody leaving. */
    private boolean seen;
    private boolean failed;

    @Override
    protected void attachBaseContext(Context base) {
        super.attachBaseContext(LauncherLocale.wrap(base));
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        open++;
        wakeForShow();
        load();
    }

    /** Sent something else while a show is up: the old one ends and the new one takes its place. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String next = intent.getStringExtra(EXTRA_ID);
        if (next == null || next.equals(id)) return;
        if (id != null) tellEnded(failed);
        setIntent(intent);
        if (web != null) web.destroy();
        web = null;
        pendingBack = null;
        failed = false;
        load();
    }

    /** Over a dark or locked screen as well. */
    @SuppressWarnings("deprecation")
    private void wakeForShow() {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                | WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setTurnScreenOn(true);
            setShowWhenLocked(true);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void load() {
        id = getIntent().getStringExtra(EXTRA_ID);
        slot = getIntent().getStringExtra(EXTRA_SLOT);
        String url = getIntent().getStringExtra(EXTRA_URL);
        if (id == null || url == null) {
            finish();
            return;
        }
        try {
            web = new WebView(this);
        } catch (RuntimeException noWebView) {
            // Some firmwares ship without a WebView.
            showFailure();
            return;
        }
        Uri home = Uri.parse(url);
        web.setBackgroundColor(Color.BLACK);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        // A game keeps its graphics level and the place it was left at
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri to = request.getUrl();
                if (CLOSE_SCHEME.equals(to.getScheme())) {
                    if ("failed".equals(to.getHost())) failed = true;
                    finish();
                    return true;
                }
                return !(Objects.equals(to.getScheme(), home.getScheme())
                        && Objects.equals(to.getAuthority(), home.getAuthority()));
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showFailure();
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) showFailure();
            }
        });
        setContentView(web);
        web.requestFocus();
        web.loadUrl(url);
    }

    private void showFailure() {
        failed = true;
        TextView text = new TextView(this);
        text.setText(R.string.polaris_show_failed);
        text.setTextColor(Color.WHITE);
        text.setBackgroundColor(Color.BLACK);
        text.setTextSize(24);
        text.setGravity(Gravity.CENTER);
        setContentView(text);
        // Said at once: the sender is waiting, and Back may be a long time coming.
        tellEnded(true);
    }

    /** Tells the Polaris the show is over, trying a few times; past that it notices by itself. */
    private void tellEnded(boolean broken) {
        Context app = getApplicationContext();
        String shown = id;
        String from = slot;
        new Thread(() -> {
            PolarisLink link = PolarisLink.load(app, from == null ? TvAccounts.SHARED : from);
            if (link == null) return;
            for (int attempt = 0; attempt < END_TRIES; attempt++) {
                try {
                    link.closeShow(shown, broken);
                    return;
                } catch (java.io.IOException unreachable) {
                    try {
                        Thread.sleep(END_RETRY_MS);
                    } catch (InterruptedException stopped) {
                        return;
                    }
                }
            }
        }, "polaris-show-end").start();
    }

    /**
     * Offers Back to the page first, at its innermost frame, which is where a game draws its menu; a page that has
     * nothing to do with it (or takes too long to say) is left.
     */
    private static final String BACK_SCRIPT = "(function(){var w=window;try{for(;;){"
            + "var f=w.document.querySelector('iframe');if(!f||!f.contentWindow.document)break;w=f.contentWindow;}"
            + "}catch(e){}"
            + "return w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'GoBack',bubbles:true,cancelable:true}));})()";
    private static final long BACK_ANSWER_MS = 2_000;

    /** A Back waiting for the page's answer. */
    private Runnable pendingBack;
    /** Set once this press of Back has already closed the show. */
    private boolean backHeld;

    /** A short press goes to the page; holding Back always leaves. */
    private boolean back(KeyEvent event) {
        long held = event.getEventTime() - event.getDownTime();
        boolean longPress = held >= ViewConfiguration.getLongPressTimeout();
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            if (event.getRepeatCount() == 0) backHeld = false;
            else if (longPress) {
                backHeld = true;
                finish();
            }
            return true;
        }
        if (backHeld || event.isCanceled()) return true;
        if (longPress) finish();
        else offerBack();
        return true;
    }

    private void offerBack() {
        if (pendingBack != null) return;
        WebView page = web;
        pendingBack = () -> {
            pendingBack = null;
            finish();
        };
        page.postDelayed(pendingBack, BACK_ANSWER_MS);
        page.evaluateJavascript(BACK_SCRIPT, unhandled -> {
            if (pendingBack == null) return;
            page.removeCallbacks(pendingBack);
            if ("false".equals(unhandled)) pendingBack = null;
            else pendingBack.run();
        });
    }

    /** The remote's media keys do not reach a page by themselves: they are passed to it by name. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == KeyEvent.KEYCODE_BACK && web != null && !failed) return back(event);
        String key = mediaKey(event.getKeyCode());
        if (key == null || web == null) return super.dispatchKeyEvent(event);
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            web.evaluateJavascript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'" + key + "'}))", null);
        }
        return true;
    }

    static String mediaKey(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                return "MediaPlayPause";
            case KeyEvent.KEYCODE_MEDIA_PLAY:
                return "MediaPlay";
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                return "MediaPause";
            case KeyEvent.KEYCODE_MEDIA_REWIND:
                return "MediaRewind";
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                return "MediaFastForward";
            default:
                return null;
        }
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) seen = true;
    }

    /** Leaving (Home or another app included) ends the show: nothing keeps playing out of sight. */
    @Override
    protected void onStop() {
        super.onStop();
        if (seen && !isFinishing()) finish();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        open--;
        if (web != null) web.destroy();
        if (id != null && isFinishing()) tellEnded(failed);
    }
}
