package com.dsolovyo.aifinancialhub

import android.app.Activity
import android.util.Log
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import org.json.JSONArray
import org.json.JSONObject

/**
 * Google Play Billing for Financial Hub (mirrors OBD2 Pro Link's BillingManager).
 *
 * Products (create in Play Console with these exact IDs before flipping FH_FLAGS.pro = true):
 *   subscription "ai_addon"         base plan "monthly" (launch-first optional AI Coach add-on)
 *   subscription "pro"              base plans "monthly" ($3.99) and "yearly" ($29.99, 14-day trial)
 *   one-time     "founder_lifetime" ($79.99 / launch promo)
 *
 * Loads prices from Play, launches purchases with obfuscatedAccountId = installId,
 * acknowledges them, and hands purchase tokens to the web UI for server-side verification
 * against Supabase fh-billing. Events go back via window.__onBilling(eventName, json).
 */
class BillingManager(
    private val activity: Activity,
    private val emit: (event: String, json: String) -> Unit,
) : PurchasesUpdatedListener {

    companion object {
        private const val TAG = "BillingManager"
        val SUBS = listOf("ai_addon", "pro")
        val ONE_TIME = listOf("founder_lifetime")
    }

    private val products = mutableMapOf<String, ProductDetails>()

    private val client: BillingClient = BillingClient.newBuilder(activity)
        .setListener(this)
        .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
        .enableAutoServiceReconnection()
        .build()

    private fun withConnection(block: () -> Unit) {
        if (client.isReady) { block(); return }
        client.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                if (result.responseCode == BillingClient.BillingResponseCode.OK) block()
                else emitError("setup", result)
            }
            override fun onBillingServiceDisconnected() { /* auto reconnection enabled */ }
        })
    }

    private fun emitError(stage: String, r: BillingResult) {
        emit(
            "error",
            JSONObject()
                .put("stage", stage)
                .put("code", r.responseCode)
                .put("message", r.debugMessage ?: "")
                .toString()
        )
    }

    /** Loads product details and localized prices from Google Play; emits "products". */
    fun queryProducts() = withConnection {
        val subsParams = QueryProductDetailsParams.newBuilder().setProductList(SUBS.map {
            QueryProductDetailsParams.Product.newBuilder()
                .setProductId(it)
                .setProductType(BillingClient.ProductType.SUBS)
                .build()
        }).build()
        client.queryProductDetailsAsync(subsParams) { r1, res1 ->
            if (r1.responseCode == BillingClient.BillingResponseCode.OK) {
                res1.productDetailsList.forEach { products[it.productId] = it }
            }
            val inappParams = QueryProductDetailsParams.newBuilder().setProductList(ONE_TIME.map {
                QueryProductDetailsParams.Product.newBuilder()
                    .setProductId(it)
                    .setProductType(BillingClient.ProductType.INAPP)
                    .build()
            }).build()
            client.queryProductDetailsAsync(inappParams) { r2, res2 ->
                if (r2.responseCode == BillingClient.BillingResponseCode.OK) {
                    res2.productDetailsList.forEach { products[it.productId] = it }
                }
                emit("products", productsJson().toString())
            }
        }
    }

    private fun productsJson(): JSONArray {
        val arr = JSONArray()
        products.values.forEach { pd ->
            val o = JSONObject()
                .put("productId", pd.productId)
                .put("type", pd.productType)
                .put("title", pd.name)
                .put("description", pd.description)
            pd.subscriptionOfferDetails?.let { offers ->
                val oa = JSONArray()
                offers.forEach { od ->
                    val phases = JSONArray()
                    od.pricingPhases.pricingPhaseList.forEach { ph ->
                        phases.put(
                            JSONObject()
                                .put("price", ph.formattedPrice)
                                .put("micros", ph.priceAmountMicros)
                                .put("currency", ph.priceCurrencyCode)
                                .put("period", ph.billingPeriod)
                                .put("cycles", ph.billingCycleCount)
                        )
                    }
                    oa.put(
                        JSONObject()
                            .put("basePlanId", od.basePlanId)
                            .put("offerId", od.offerId ?: "")
                            .put("phases", phases)
                    )
                }
                o.put("offers", oa)
            }
            pd.oneTimePurchaseOfferDetails?.let { ot ->
                o.put("price", ot.formattedPrice)
                    .put("micros", ot.priceAmountMicros)
                    .put("currency", ot.priceCurrencyCode)
            }
            arr.put(o)
        }
        return arr
    }

    /**
     * Starts a Play purchase flow. For subscriptions, basePlanId selects the plan and prefers
     * any eligible free-trial / intro offer. accountId ties the purchase to this install_id.
     */
    fun buy(productId: String, basePlanId: String?, accountId: String) = withConnection {
        val pd = products[productId]
        if (pd == null) {
            emit("error", JSONObject().put("stage", "buy").put("message", "product not loaded: $productId").toString())
            return@withConnection
        }
        val params = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(pd)
        if (pd.productType == BillingClient.ProductType.SUBS) {
            val cleanPlan = basePlanId?.takeIf { it.isNotBlank() }
            val offers = pd.subscriptionOfferDetails.orEmpty().filter { cleanPlan == null || it.basePlanId == cleanPlan }
            val chosen = offers.firstOrNull { it.offerId != null } ?: offers.firstOrNull()
            if (chosen == null) {
                emit("error", JSONObject().put("stage", "buy").put("message", "no plan $basePlanId").toString())
                return@withConnection
            }
            params.setOfferToken(chosen.offerToken)
        } else {
            pd.oneTimePurchaseOfferDetailsList?.firstOrNull()?.offerToken?.let { params.setOfferToken(it) }
        }
        val flow = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(listOf(params.build()))
            .setObfuscatedAccountId(accountId.take(64))
            .build()
        activity.runOnUiThread {
            val r = client.launchBillingFlow(activity, flow)
            if (r.responseCode != BillingClient.BillingResponseCode.OK) emitError("launch", r)
        }
    }

    /** Re-reads the user's current Play purchases (new phone / reinstall); emits "purchases". */
    fun restore() = withConnection {
        val all = mutableListOf<Purchase>()
        client.queryPurchasesAsync(
            QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build()
        ) { _, subs ->
            all.addAll(subs)
            client.queryPurchasesAsync(
                QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build()
            ) { _, inapp ->
                all.addAll(inapp)
                handle(all, restored = true)
            }
        }
    }

    override fun onPurchasesUpdated(result: BillingResult, purchases: MutableList<Purchase>?) {
        when (result.responseCode) {
            BillingClient.BillingResponseCode.OK -> handle(purchases.orEmpty(), restored = false)
            BillingClient.BillingResponseCode.USER_CANCELED -> emit("cancelled", "{}")
            else -> emitError("purchase", result)
        }
    }

    private fun handle(list: List<Purchase>, restored: Boolean) {
        val arr = JSONArray()
        list.forEach { p ->
            val purchased = p.purchaseState == Purchase.PurchaseState.PURCHASED
            if (purchased && !p.isAcknowledged) {
                client.acknowledgePurchase(
                    AcknowledgePurchaseParams.newBuilder().setPurchaseToken(p.purchaseToken).build()
                ) { r ->
                    if (r.responseCode != BillingClient.BillingResponseCode.OK) {
                        Log.w(TAG, "ack failed ${r.debugMessage}")
                    }
                }
            }
            p.products.forEach { productId ->
                arr.put(
                    JSONObject()
                        .put("productId", productId)
                        .put("type", if (productId in ONE_TIME) "inapp" else "subs")
                        .put("purchaseToken", p.purchaseToken)
                        .put("state", if (purchased) "purchased" else "pending")
                        .put("autoRenewing", p.isAutoRenewing)
                )
            }
        }
        emit("purchases", JSONObject().put("restored", restored).put("items", arr).toString())
    }

    fun end() = runCatching { client.endConnection() }
}
