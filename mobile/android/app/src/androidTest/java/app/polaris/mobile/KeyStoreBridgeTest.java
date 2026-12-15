package app.polaris.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;

import android.webkit.WebView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * The bridge the dashboard's page calls, in a real WebView: `window.PolarisKeyStore` registered the way
 * HomeActivity registers it, sealing from JavaScript and opening the result again from JavaScript.
 */
@RunWith(AndroidJUnit4.class)
public class KeyStoreBridgeTest {
    private static final String ORIGIN = "https://polaris.example.test";

    private static String run(WebView view, String script) throws InterruptedException {
        AtomicReference<String> answer = new AtomicReference<>();
        CountDownLatch done = new CountDownLatch(1);
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> view.evaluateJavascript(script, value -> {
            answer.set(value);
            done.countDown();
        }));
        if (!done.await(30, TimeUnit.SECONDS)) throw new AssertionError("the page did not answer: " + script);
        return answer.get();
    }

    @Test
    public void thePageSealsAndOpensThroughTheBridge() throws Exception {
        AtomicReference<WebView> made = new AtomicReference<>();
        CountDownLatch loaded = new CountDownLatch(1);
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            WebView view = new WebView(InstrumentationRegistry.getInstrumentation().getTargetContext());
            view.getSettings().setJavaScriptEnabled(true);
            view.addJavascriptInterface(new ChatKeyStore(ORIGIN), "PolarisKeyStore");
            view.setWebViewClient(new android.webkit.WebViewClient() {
                @Override
                public void onPageFinished(WebView page, String url) {
                    loaded.countDown();
                }
            });
            view.loadDataWithBaseURL(ORIGIN + "/", "<!DOCTYPE html><title>bridge</title>", "text/html", "utf-8", null);
            made.set(view);
        });
        if (!loaded.await(30, TimeUnit.SECONDS)) throw new AssertionError("the page did not load");
        WebView view = made.get();
        String sealed = run(view, "window.PolarisKeyStore.seal('AAECAwQFBgcICQoLDA0ODw')");
        assertNotEquals("\"\"", sealed);
        assertEquals("\"AAECAwQFBgcICQoLDA0ODw\"", run(view, "window.PolarisKeyStore.open(" + sealed + ")"));
        assertEquals("\"\"", run(view, "window.PolarisKeyStore.open('AAAA' + " + sealed + ".slice(4))"));
        InstrumentationRegistry.getInstrumentation().runOnMainSync(view::destroy);
    }
}
