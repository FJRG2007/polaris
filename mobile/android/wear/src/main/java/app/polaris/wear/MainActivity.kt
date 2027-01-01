package app.polaris.wear

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.wear.compose.material.Colors
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.navigation.SwipeDismissableNavHost
import androidx.wear.compose.navigation.composable
import androidx.wear.compose.navigation.rememberSwipeDismissableNavController

/** The dashboard's primary and danger (packages/ui/src/styles/tokens.css), on the watch's own black. */
private val palette = Colors(primary = Color(0xFF7E4FEE), onPrimary = Color.White, error = Color(0xFFDC4751))

class MainActivity : ComponentActivity() {
    private var signedIn by mutableStateOf(false)
    private var openWaiting by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        openWaiting = intent?.getStringExtra("open") == "waiting"
        setContent { App() }
    }

    override fun onResume() {
        super.onResume()
        signedIn = Store.api(this) != null
    }

    @Composable
    private fun App() {
        MaterialTheme(colors = palette) {
            val api = if (signedIn) Store.api(this) else null
            if (api == null) {
                PairScreen { signedIn = true }
                return@MaterialTheme
            }
            val nav = rememberSwipeDismissableNavController()
            val signOut = {
                Store.signOut(this)
                signedIn = false
            }
            SwipeDismissableNavHost(navController = nav, startDestination = "home") {
                composable("home") {
                    HomeScreen(api, openWaiting, { openWaiting = false }, signOut) { nav.navigate(it) }
                }
                composable("agent/{id}") { entry ->
                    AgentScreen(api, entry.arguments?.getString("id") ?: "", signOut)
                }
                composable("new") { NewTaskScreen(api) { nav.popBackStack() } }
                composable("talk") { TalkScreen(api) { nav.popBackStack() } }
                composable("usage") { UsageScreen(api) }
            }
        }
    }
}
