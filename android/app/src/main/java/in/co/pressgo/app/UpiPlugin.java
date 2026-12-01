package in.co.pressgo.app;

import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.net.Uri;

import androidx.activity.result.ActivityResult;
import androidx.annotation.Nullable;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.List;
import java.util.Locale;

/**
 * UPI payment from inside the Android app, using NPCI's deep-linking contract.
 *
 * This is the one route that gives the customer an automatic return without a payment
 * gateway. A browser cannot do it: tapping a upi:// link in a web page hands control to
 * another app and the page never hears what happened. An Android app launching the same
 * intent with startActivityForResult gets the outcome handed back, because NPCI requires
 * the UPI app to return one.
 *
 * The money still moves bank-to-bank into the shop's own VPA. PressGo is not in the
 * payment path and takes no custody of anyone's funds, so none of the aggregator rules
 * that apply to a gateway apply here.
 *
 * WHAT THIS RESULT IS WORTH
 *
 * The status comes from the payment app on the same device. It is not signed and nothing
 * here can check it against the bank, because the money goes to a personal VPA and there
 * is no API to ask. A modified device can claim SUCCESS for a payment that never
 * happened. Google and PhonePe both say the same thing about their own flows — verify
 * before fulfilling — and here there is nothing to verify against.
 *
 * The shop has chosen to accept that: a SUCCESS marks the order paid, with the bank's
 * reference recorded against it. The exposure is one order of ironing, the shop sees the
 * money in their own app within seconds regardless, and the alternative was confirming
 * every single order by hand. See the upiIntentResult branch in server.js.
 *
 * Every unclear outcome is reported PENDING rather than FAILED, deliberately. A customer
 * whose money left their account must never be told the payment failed; that is the one
 * error here that sends somebody to their bank. Unknown means unknown.
 */
@CapacitorPlugin(name = "Upi")
public class UpiPlugin extends Plugin {

    /**
     * Whether this phone has anything that can handle a UPI intent. The web layer uses
     * this to decide whether to offer the native route at all, rather than offering a
     * button that does nothing — which is exactly how the browser version failed.
     */
    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject out = new JSObject();
        out.put("available", !upiApps().isEmpty());
        out.put("count", upiApps().size());
        call.resolve(out);
    }

    @PluginMethod
    public void pay(PluginCall call) {
        String uri = call.getString("uri");

        // Only ever launch a UPI payment. This plugin is reachable from the WebView, so
        // without this check a compromised page could use it as a general "open any
        // intent" primitive.
        if (uri == null || !uri.startsWith("upi://pay?")) {
            call.reject("A UPI payment link is required.", "BAD_URI");
            return;
        }

        if (upiApps().isEmpty()) {
            call.reject("No UPI app is installed on this phone.", "NO_UPI_APP");
            return;
        }

        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(uri));

        // A chooser rather than a guess at the default handler. The default is what sent
        // payments to an app that could not complete them; letting the customer pick the
        // app they actually bank with is the fix, and it costs one tap.
        Intent chooser = Intent.createChooser(intent, "Pay with");
        startActivityForResult(call, chooser, "handleUpiResult");
    }

    @ActivityCallback
    private void handleUpiResult(@Nullable PluginCall call, @Nullable ActivityResult result) {
        if (call == null) return;

        String response = null;
        if (result != null && result.getData() != null) {
            // "response" is what the deep-linking spec names. Some apps have been seen
            // to use "Status" as a bare extra instead, so fall back to it rather than
            // discarding an outcome the customer already lived through.
            response = result.getData().getStringExtra("response");
            if (response == null) response = result.getData().getStringExtra("Status");
        }

        JSObject out = new JSObject();
        out.put("raw", response == null ? "" : response);

        if (response == null) {
            // The payment app returned nothing — commonly a back-press, but also what
            // some apps do after a payment that went through. Unknowable from here.
            out.put("status", "PENDING");
            out.put("reference", "");
            call.resolve(out);
            return;
        }

        String status = field(response, "status");
        String code = field(response, "responsecode");
        String ref = field(response, "txnref");
        if (ref.isEmpty()) ref = field(response, "txnid");

        out.put("reference", ref);
        out.put("status", classify(status, code, response));
        call.resolve(out);
    }

    /**
     * SUCCESS only on an unambiguous success. Everything that is not clearly a failure
     * is PENDING, including statuses this code has never seen — a new app's spelling
     * must not become a false "your payment failed".
     */
    private String classify(String status, String code, String raw) {
        String s = (status.isEmpty() ? raw : status).toLowerCase(Locale.ROOT);

        boolean saysSuccess = s.contains("success") || code.equals("00");
        boolean saysFailure = s.contains("fail") || s.contains("declin") || s.contains("reject");

        // Both, or neither, means the response is not telling us plainly. That is a
        // question for a human with the shop's payment app open, not something to
        // resolve by picking whichever check happened to run first.
        if (saysSuccess && !saysFailure) return "SUCCESS";
        if (saysFailure && !saysSuccess) return "FAILED";
        // "SUBMITTED" is the spec's word for a payment still being processed by the bank.
        return "PENDING";
    }

    /**
     * Reads one field out of the response string.
     *
     * Case varies between payment apps — Status, status and STATUS have all been
     * reported — so both the key and the comparison are lowercased. Split on the first
     * '=' only, because a reference can legitimately contain one.
     */
    private String field(String response, String wanted) {
        for (String pair : response.split("&")) {
            int eq = pair.indexOf('=');
            if (eq <= 0) continue;
            if (pair.substring(0, eq).trim().toLowerCase(Locale.ROOT).equals(wanted)) {
                return pair.substring(eq + 1).trim();
            }
        }
        return "";
    }

    private List<ResolveInfo> upiApps() {
        Intent probe = new Intent(Intent.ACTION_VIEW, Uri.parse("upi://pay"));
        // Needs the <queries> block in AndroidManifest.xml: from Android 11 this returns
        // an empty list without it, however many UPI apps are installed.
        return getContext().getPackageManager().queryIntentActivities(probe, 0);
    }
}
