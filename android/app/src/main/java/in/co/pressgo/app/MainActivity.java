package in.co.pressgo.app;

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Before super.onCreate, not after: BridgeActivity builds the bridge and loads
        // its plugins inside its own onCreate, so a plugin registered afterwards is
        // never seen and the WebView gets "Upi plugin is not implemented on android".
        registerPlugin(UpiPlugin.class);

        super.onCreate(savedInstanceState);
        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
    }
}
