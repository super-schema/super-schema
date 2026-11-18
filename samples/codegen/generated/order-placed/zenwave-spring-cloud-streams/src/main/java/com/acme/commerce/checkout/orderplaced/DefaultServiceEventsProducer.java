package com.acme.commerce.checkout.orderplaced;

import com.acme.commerce.checkout.orderplaced.*;

/**
 * 
 */
@jakarta.annotation.Generated(value = "io.zenwave360.sdk.plugins.SpringCloudStreams3Plugin",
		date = "2023-11-14T22:13:20.000Z")
public interface DefaultServiceEventsProducer {

	/**
	 * 
	 */
	boolean publishOrderPlaced(OrderPlaced payload, OrderPlacedHeaders headers);

	default boolean publishOrderPlaced(OrderPlaced payload) {
		return publishOrderPlaced(payload, null);
	};

	static class OrderPlacedHeaders extends java.util.HashMap<String, Object> {

		/** Request correlation id */
		public OrderPlacedHeaders correlationId(String correlationId) {
			return set("correlationId", correlationId);
		}

		public OrderPlacedHeaders set(String header, Object value) {
			put(header, value);
			return this;
		}

	}

}
