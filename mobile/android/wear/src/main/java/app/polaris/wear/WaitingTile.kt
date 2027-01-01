package app.polaris.wear

import android.content.Context
import androidx.concurrent.futures.CallbackToFutureAdapter
import androidx.wear.protolayout.ActionBuilders
import androidx.wear.protolayout.LayoutElementBuilders
import androidx.wear.protolayout.ModifiersBuilders
import androidx.wear.protolayout.ResourceBuilders
import androidx.wear.protolayout.TimelineBuilders
import androidx.wear.tiles.RequestBuilders
import androidx.wear.tiles.TileBuilders
import androidx.wear.tiles.TileService
import com.google.common.util.concurrent.ListenableFuture

/** How many agents wait for you; a tap opens the first. */
class WaitingTile : TileService() {
    override fun onTileRequest(request: RequestBuilders.TileRequest): ListenableFuture<TileBuilders.Tile> =
        CallbackToFutureAdapter.getFuture { done ->
            Thread {
                // The number as the server has it now, else the one last read.
                val api = Store.api(this)
                if (api != null) runCatching { Store.noteWaiting(this, readHome(api.get("home")).waiting) }
                done.set(tile(Store.waiting(this), api != null))
            }.start()
            "waiting-tile"
        }

    override fun onTileResourcesRequest(request: RequestBuilders.ResourcesRequest): ListenableFuture<ResourceBuilders.Resources> =
        CallbackToFutureAdapter.getFuture { done ->
            done.set(ResourceBuilders.Resources.Builder().setVersion("1").build())
            "waiting-resources"
        }

    private fun tile(count: Int, signedIn: Boolean): TileBuilders.Tile {
        val open = ActionBuilders.LaunchAction.Builder()
            .setAndroidActivity(
                ActionBuilders.AndroidActivity.Builder()
                    .setPackageName(packageName)
                    .setClassName(MainActivity::class.java.name)
                    .addKeyToExtraMapping("open", ActionBuilders.AndroidStringExtra.Builder().setValue("waiting").build())
                    .build()
            )
            .build()
        val click = ModifiersBuilders.Clickable.Builder().setId("open").setOnClick(open).build()
        val column = LayoutElementBuilders.Column.Builder()
            .setModifiers(ModifiersBuilders.Modifiers.Builder().setClickable(click).build())
            .addContent(text(if (signedIn) count.toString() else "Polaris"))
            .addContent(text(getString(if (signedIn) R.string.tile_waiting else R.string.tile_add)))
            .build()
        return TileBuilders.Tile.Builder()
            .setResourcesVersion("1")
            .setFreshnessIntervalMillis(15 * 60_000)
            .setTileTimeline(TimelineBuilders.Timeline.fromLayoutElement(column))
            .build()
    }

    private fun text(words: String) = LayoutElementBuilders.Text.Builder().setText(words).build()

    companion object {
        fun update(context: Context) = TileService.getUpdater(context).requestUpdate(WaitingTile::class.java)
    }
}
