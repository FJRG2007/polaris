package app.polaris.mobile;

import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.content.Intent;
import android.os.Build;
import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;
import java.util.ArrayList;
import java.util.List;

/**
 * A starred control in Quick Settings: the first, second and third have a tile each. From a locked phone the lock is
 * opened first, and a door still asks for it again.
 */
public abstract class ControlTile extends TileService {
    abstract int position();

    public static final class First extends ControlTile {
        @Override
        int position() {
            return 0;
        }
    }

    public static final class Second extends ControlTile {
        @Override
        int position() {
            return 1;
        }
    }

    public static final class Third extends ControlTile {
        @Override
        int position() {
            return 2;
        }
    }

    private Controls.Control control() {
        List<Controls.Control> starred = new ArrayList<>();
        for (Controls.Control control : ControlsClient.cached(this)) {
            if (control.favorite && control.primary() != null) starred.add(control);
        }
        return position() < starred.size() ? starred.get(position()) : null;
    }

    @Override
    public void onStartListening() {
        Tile tile = getQsTile();
        if (tile == null) return;
        Controls.Control control = control();
        tile.setLabel(control == null ? getString(R.string.tile_empty) : control.name);
        boolean on = control != null && ("on".equals(control.state) || "unlocked".equals(control.state));
        tile.setState(control == null ? Tile.STATE_UNAVAILABLE : on ? Tile.STATE_ACTIVE : Tile.STATE_INACTIVE);
        tile.updateTile();
    }

    @Override
    public void onClick() {
        Controls.Control control = control();
        if (control == null) return;
        Intent press = ControlActionActivity.intent(this, control.id, null, false);
        if (isLocked()) unlockAndRun(() -> start(press));
        else start(press);
    }

    @SuppressWarnings("deprecation")
    @SuppressLint("StartActivityAndCollapseDeprecated")
    private void start(Intent press) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startActivityAndCollapse(PendingIntent.getActivity(this, position(), press,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        } else {
            startActivityAndCollapse(press);
        }
    }
}
