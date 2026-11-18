package com.acme.identity.accounts.accountchanged;

import com.acme.identity.accounts.accountchanged.*;

/**
 * 
 */
@jakarta.annotation.Generated(value = "io.zenwave360.sdk.plugins.SpringCloudStreams3Plugin",
		date = "2023-11-14T22:13:20.000Z")
public interface DefaultServiceEventsProducer {

	/**
	 * 
	 */
	boolean onAccountChanged(AccountChanged payload, AccountChangedHeaders headers);

	default boolean onAccountChanged(AccountChanged payload) {
		return onAccountChanged(payload, null);
	};

	static class AccountChangedHeaders extends java.util.HashMap<String, Object> {

		public AccountChangedHeaders set(String header, Object value) {
			put(header, value);
			return this;
		}

	}

}
