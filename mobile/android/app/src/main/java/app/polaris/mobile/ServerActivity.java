package app.polaris.mobile;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ProgressBar;
import android.widget.TextView;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Where the phone is told about a Polaris to open: one field for the address, checked against the server before it
 * is added to the list, with the reason on screen when it is not one. The one added opens straight away.
 */
public final class ServerActivity extends Activity {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private EditText address;
    private Button connect;
    private ProgressBar busy;
    private TextView problem;
    private int attempt;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        setContentView(R.layout.activity_server);
        SystemInsets.pad(findViewById(R.id.root));
        address = findViewById(R.id.address);
        connect = findViewById(R.id.connect);
        busy = findViewById(R.id.busy);
        problem = findViewById(R.id.problem);
        connect.setOnClickListener(view -> submit());
        address.setOnEditorActionListener((view, action, event) -> {
            boolean enter = event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER;
            if (action == EditorInfo.IME_ACTION_GO || enter) {
                submit();
                return true;
            }
            return false;
        });
    }

    private void submit() {
        // The code the desktop app copies, pasted here instead of an address: every server on it, at once.
        java.util.List<HostList.Entry> list = HostList.read(address.getText().toString());
        if (list != null) {
            if (list.isEmpty()) {
                show(getString(R.string.link_hosts_invalid));
                return;
            }
            ServerStore.importHosts(this, list);
            HomeActivity.reopen(this);
            finish();
            return;
        }
        String typed = address.getText().toString();
        // An access link (AccessLink) is exchanged for its credential before its address is checked.
        AccessLink link = AccessLink.parse(typed);
        String origin = link != null ? link.origin : ServerAddress.origin(typed);
        if (origin == null) {
            show(getString(R.string.server_invalid));
            return;
        }
        int mine = ++attempt;
        setBusy(true);
        problem.setVisibility(View.GONE);
        worker.execute(() -> {
            String refused = link != null ? IpAccess.redeem(this, link) : null;
            ServerProbe.Verdict verdict = refused == null ? ServerProbe.probe(this, origin) : null;
            main.post(() -> {
                if (mine != attempt || isFinishing()) return;
                setBusy(false);
                if (refused != null) {
                    show(refused);
                } else if (verdict == ServerProbe.Verdict.POLARIS) {
                    ServerStore.add(this, origin);
                    HomeActivity.reopen(this);
                    finish();
                } else {
                    show(getString(reason(verdict)));
                }
            });
        });
    }

    static int reason(ServerProbe.Verdict verdict) {
        switch (verdict) {
            case STARTING:
                return R.string.server_starting;
            case REDIRECTS:
                return R.string.server_redirects;
            case UNREACHABLE:
                return R.string.server_unreachable;
            default:
                return R.string.server_not_polaris;
        }
    }

    private void setBusy(boolean on) {
        busy.setVisibility(on ? View.VISIBLE : View.GONE);
        connect.setEnabled(!on);
        address.setEnabled(!on);
    }

    private void show(String text) {
        problem.setText(text);
        problem.setVisibility(View.VISIBLE);
    }

    @Override
    protected void onDestroy() {
        worker.shutdownNow();
        super.onDestroy();
    }
}
